import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 180_000;
const ANRUFKOSTEN_TAKT_MS = 60_000;
const KURZER_TAKT_MS = 200;
const TAKT_MELDUNG = "[test-takt] lauf=";
const TAKT_ZEILEN = /\[test-takt\] lauf=(\d+)/g;
const LAEUFE_ZUR_SICHERHEIT = 3;
const MS_JE_MINUTE = 60_000;
const MS_JE_STUNDE = 3_600_000;
const GESPRAECH_PFAD = "/v1/convai/conversations/";
const ALTES_DATUM = "2020-01-01T00:00:00.000Z";
const ECHTE_KOSTEN_MIKRO_CENT = 4321;

const EINE_MINUTE_NACH_ENDE_S = 95;
const ZWEIEINHALB_MINUTEN_NACH_ENDE_S = 150;
const DREI_MINUTEN_NACH_ENDE_S = 180;
const VOR_DER_REIFEZEIT_MS = 4 * MS_JE_STUNDE + 50 * MS_JE_MINUTE;
const UEBER_DIE_REIFEZEIT_MS = 10 * MS_JE_MINUTE;
const SECHS_STUNDEN_S = 6 * 3600;
const DREIUNDSIEBZIG_STUNDEN_S = 73 * 3600;

const GESPRAECH_61_S = 61;
const GESPRAECH_30_S = 30;
const GESPRAECH_45_S = 45;

const ERSTER_BETRAG_USD = 0.12;
const HOEHERER_BETRAG_USD = 0.15;
const NIEDRIGERER_BETRAG_USD = 0.1;
const SPAETERER_BETRAG_USD = 0.13;
const EINGEHEND_BETRAG_USD = 0.05;
const ERSTER_BETRAG_MIKRO_USD = 120_000;
const HOEHERER_BETRAG_MIKRO_USD = 150_000;
const NIEDRIGERER_BETRAG_MIKRO_USD = 100_000;
const SPAETERER_BETRAG_MIKRO_USD = 130_000;
const EINGEHEND_BETRAG_MIKRO_USD = 50_000;
const MOBIL_ZWEI_MINUTEN_MIKRO_USD = 80_200;
const EINGEHEND_EINE_MINUTE_MIKRO_USD = 18_700;

const MOBILNUMMER = "+4915112345678";
const EIGENE_NUMMER = "+493012345678";
const NUMMER_OHNE_PREIS = "+14155550100";

const TAKT_VORLADEN = [
  "const echt = globalThis.setInterval;",
  "let laeufe = 0;",
  "globalThis.setInterval = (funktion, ms, ...rest) => {",
  `  if (ms !== ${ANRUFKOSTEN_TAKT_MS}) return echt(funktion, ms, ...rest);`,
  "  return echt((...args) => {",
  "    const ergebnis = funktion(...args);",
  `    setImmediate(() => { laeufe += 1; console.log("${TAKT_MELDUNG}" + laeufe); });`,
  "    return ergebnis;",
  `  }, ${KURZER_TAKT_MS}, ...rest);`,
  "};",
].join("\n");

const ZEITEN_SETZEN = `WITH basis AS (SELECT now() - make_interval(secs => $2::float8) AS ende)
  UPDATE call SET
    ended_at = to_char(basis.ende AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    answered_at = CASE WHEN $3::float8 IS NULL THEN NULL
      ELSE to_char((basis.ende - make_interval(secs => $3::float8)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
  FROM basis WHERE call.id = $1`;

const ZEILEN_LESEN = `SELECT call_id, tenant_id, elevenlabs_mikro_usd::float8 AS elevenlabs_mikro_usd,
    elevenlabs_geprueft_am IS NOT NULL AS geprueft, telnyx_minuten::float8 AS telnyx_minuten, telnyx_mikro_usd::float8 AS telnyx_mikro_usd
  FROM anruf_kosten ORDER BY call_id`;

function gespraech(costFiat, dauerSekunden = GESPRAECH_61_S) {
  return { status: 200, koerper: { status: "done", metadata: { cost_fiat: costFiat, call_duration_secs: dauerSekunden } } };
}

const gespraechMitMetadaten = (metadata) => ({ status: 200, koerper: { status: "done", metadata } });
const STOERUNG = Object.freeze({ status: 500, koerper: { detail: "intern" } });

async function starteElAttrappe() {
  const antworten = new Map();
  const abrufe = new Map();
  const gehalten = new Map();
  const beantworte = (id, antwort) => {
    const vorgabe = (id && antworten.get(id)) ?? { status: 404, koerper: {} };
    const koerper = id ? { conversation_id: id, ...vorgabe.koerper } : vorgabe.koerper;
    antwort.writeHead(vorgabe.status, { "content-type": "application/json" });
    antwort.end(JSON.stringify(koerper));
  };
  const server = http.createServer((anfrage, antwort) => {
    const pfad = new URL(anfrage.url, "http://el.test").pathname;
    const id = pfad.startsWith(GESPRAECH_PFAD) ? decodeURIComponent(pfad.slice(GESPRAECH_PFAD.length)) : null;
    if (anfrage.method === "GET" && id) abrufe.set(id, (abrufe.get(id) ?? 0) + 1);
    if (id && gehalten.has(id)) gehalten.get(id).push(() => beantworte(id, antwort));
    else beantworte(id, antwort);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    antworte: (gespraechId, vorgabe) => antworten.set(gespraechId, vorgabe),
    abrufe: (gespraechId) => abrufe.get(gespraechId) ?? 0,
    halte: (gespraechId) => {
      gehalten.set(gespraechId, []);
      return () => {
        const wartende = gehalten.get(gespraechId) ?? [];
        gehalten.delete(gespraechId);
        for (const antworten of wartende) antworten();
      };
    },
    close: () => {
      for (const id of [...gehalten.keys()]) for (const antworten of gehalten.get(id)) antworten();
      gehalten.clear();
      return new Promise((fertig) => server.close(fertig));
    },
  };
}

function beendeterAnruf({ id, direction = "outbound", to = MOBILNUMMER, angenommen = true, gespraechId = null, unklar = null }) {
  return seedCall({
    id,
    direction,
    to,
    status: "completed",
    startedAt: ALTES_DATUM,
    answeredAt: angenommen ? ALTES_DATUM : null,
    endedAt: ALTES_DATUM,
    billedAt: ALTES_DATUM,
    elevenlabsConversationId: gespraechId,
    answeredUnclearReason: unklar,
    actualCostMicroCents: ECHTE_KOSTEN_MIKRO_CENT,
  });
}

async function mitDienst(t, anrufe, lauf) {
  const attrappe = await starteElAttrappe();
  let srv;
  try {
    srv = await starteHermesAufPglite({
      seed: seedState({ calls: anrufe }),
      env: { ELEVENLABS_API_BASE: attrappe.url, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(TAKT_VORLADEN)}` },
    });
    await lauf({ t, srv, attrappe });
  } finally {
    await srv?.stop();
    await attrappe.close();
  }
}

async function erwarteTabelle(srv) {
  const { rows } = await srv.sql("SELECT to_regclass('anruf_kosten') IS NOT NULL AS da");
  assert.equal(rows[0].da, true, "Die Migration legt die Tabelle anruf_kosten an: eine Zeile je Anruf mit den Kosten von ElevenLabs und Telnyx");
}

async function setzeZeiten(srv, callId, { endeVorSekunden, gespraechSekunden = null }) {
  await srv.sql(ZEITEN_SETZEN, [callId, endeVorSekunden, gespraechSekunden]);
}

async function zeilen(srv) {
  const { rows } = await srv.sql(ZEILEN_LESEN);
  return Object.fromEntries(rows.map(({ call_id: callId, ...werte }) => [callId, werte]));
}

const kostenMeldungen = (srv, callId = null) =>
  srv.stdout.split("\n").filter((logZeile) => logZeile.includes("[anrufkosten] quelle=") && (callId === null || logZeile.endsWith(` call=${callId}`)));

const laeufeBisher = (srv) => Math.max(0, ...[...srv.stdout.matchAll(TAKT_ZEILEN)].map((treffer) => Number(treffer[1])));

async function warteLaeufe(t, srv, anzahl = LAEUFE_ZUR_SICHERHEIT) {
  const ziel = laeufeBisher(srv) + anzahl;
  await srv.warteBis(t, () => laeufeBisher(srv) >= ziel);
}

const warteZeilen = (t, srv, bedingung) => srv.warteBis(t, async () => {
  const stand = await zeilen(srv);
  return bedingung(stand) ? stand : null;
});

const zeile = (tenantId, { el, geprueft, minuten, telnyx }) => ({
  tenant_id: tenantId,
  elevenlabs_mikro_usd: el,
  geprueft,
  telnyx_minuten: minuten,
  telnyx_mikro_usd: telnyx,
});

const KUNDENSTAND = [
  ["SELECT row_to_json(u)::text AS z FROM usage u WHERE tenant_id = $1", "usage"],
  ["SELECT row_to_json(b)::text AS z FROM tenant_budget b WHERE tenant_id = $1", "tenant_budget"],
  ["SELECT count(*)::int::text AS z FROM usage_event WHERE tenant_id = $1", "usage_event"],
  ["SELECT id || ':' || coalesce(estimated_cost_cents::text, '-') || ':' || coalesce(actual_cost_micro_cents::text, '-') AS z FROM call WHERE tenant_id = $1 ORDER BY id", "call"],
];

async function kundenstand(srv) {
  const stand = {};
  for (const [abfrage, name] of KUNDENSTAND) stand[name] = (await srv.sql(abfrage, [BOOTSTRAP_TENANT_ID])).rows.map((r) => r.z);
  return stand;
}

test("anrufkosten: ausgehend steht der vorläufige Wert 2 bis 3 Minuten nach Ende, nach 5 Stunden wird ElevenLabs einmal nachgeprüft, Grenzen des Kunden bleiben", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anrufe = ["zeuge", "hoeher", "niedriger", "gleich"].map((name) => beendeterAnruf({ id: `call_ak_${name}`, gespraechId: `conv_ak_${name}` }));
  await mitDienst(t, anrufe, async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    for (const anruf of anrufe) attrappe.antworte(anruf.elevenlabsConversationId, gespraech(ERSTER_BETRAG_USD));
    await srv.uhr.anhalten();
    await setzeZeiten(srv, "call_ak_zeuge", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });
    for (const name of ["hoeher", "niedriger", "gleich"])
      await setzeZeiten(srv, `call_ak_${name}`, { endeVorSekunden: EINE_MINUTE_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });

    await warteZeilen(t, srv, (stand) => stand.call_ak_zeuge);
    const vorher = await kundenstand(srv);
    const nachEinerMinute = await zeilen(srv);
    for (const name of ["hoeher", "niedriger", "gleich"]) {
      assert.equal(nachEinerMinute[`call_ak_${name}`], undefined, `1 Minute nach Ende steht für call_ak_${name} noch keine Zeile`);
      assert.equal(attrappe.abrufe(`conv_ak_${name}`), 0, `1 Minute nach Ende fragt der Lauf ElevenLabs für call_ak_${name} nicht ab`);
    }

    await srv.uhr.vorstellen(MS_JE_MINUTE);
    const vorlaeufig = await warteZeilen(t, srv, (stand) => stand.call_ak_hoeher && stand.call_ak_niedriger && stand.call_ak_gleich);
    const ersterWert = zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, geprueft: false, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD });
    for (const name of ["hoeher", "niedriger", "gleich"]) assert.deepEqual(vorlaeufig[`call_ak_${name}`], ersterWert);

    attrappe.antworte("conv_ak_hoeher", gespraech(HOEHERER_BETRAG_USD));
    attrappe.antworte("conv_ak_niedriger", gespraech(NIEDRIGERER_BETRAG_USD));
    await srv.uhr.vorstellen(VOR_DER_REIFEZEIT_MS);
    await warteLaeufe(t, srv);
    const vorDerReife = await zeilen(srv);
    for (const name of ["hoeher", "niedriger", "gleich"]) {
      assert.equal(attrappe.abrufe(`conv_ak_${name}`), 1, `vor 5 Stunden fragt der Lauf ElevenLabs für call_ak_${name} nicht noch einmal ab`);
      assert.deepEqual(vorDerReife[`call_ak_${name}`], ersterWert);
    }

    await srv.uhr.vorstellen(UEBER_DIE_REIFEZEIT_MS);
    const geprueft = await warteZeilen(t, srv, (stand) => ["hoeher", "niedriger", "gleich"].every((name) => stand[`call_ak_${name}`]?.geprueft));
    const nachgeprueft = (el) => zeile(BOOTSTRAP_TENANT_ID, { el, geprueft: true, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD });
    assert.deepEqual(geprueft.call_ak_hoeher, nachgeprueft(HOEHERER_BETRAG_MIKRO_USD), "nach 5 Stunden gilt der höhere Betrag von ElevenLabs");
    assert.deepEqual(geprueft.call_ak_niedriger, nachgeprueft(NIEDRIGERER_BETRAG_MIKRO_USD), "nach 5 Stunden gilt auch der niedrigere Betrag von ElevenLabs");
    assert.deepEqual(geprueft.call_ak_gleich, nachgeprueft(ERSTER_BETRAG_MIKRO_USD));

    await warteLaeufe(t, srv);
    for (const name of ["hoeher", "niedriger", "gleich"])
      assert.equal(attrappe.abrufe(`conv_ak_${name}`), 2, `nach der Nachprüfung fragt kein Lauf ElevenLabs für call_ak_${name} mehr ab`);
    assert.deepEqual(await kundenstand(srv), vorher, "Nutzung, Kostendecke und Kostenspalten des Anrufs bleiben unverändert");
  });
});

test("anrufkosten: antwortet ElevenLabs langsam, fragt kein überlappender Lauf dasselbe Gespräch ein zweites Mal ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = beendeterAnruf({ id: "call_ak_ueberlapp", gespraechId: "conv_ak_ueberlapp" });
  await mitDienst(t, [anruf], async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    attrappe.antworte("conv_ak_ueberlapp", gespraech(ERSTER_BETRAG_USD));
    const freigeben = attrappe.halte("conv_ak_ueberlapp");
    await srv.uhr.anhalten();
    await setzeZeiten(srv, anruf.id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });

    await srv.warteBis(t, () => attrappe.abrufe("conv_ak_ueberlapp") >= 1);
    await warteLaeufe(t, srv, 5);
    assert.equal(attrappe.abrufe("conv_ak_ueberlapp"), 1, "solange ElevenLabs noch antwortet, fragt kein weiterer Lauf dasselbe Gespräch ab");

    freigeben();
    const stand = await warteZeilen(t, srv, (z) => z.call_ak_ueberlapp);
    assert.deepEqual(stand, {
      call_ak_ueberlapp: zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, geprueft: false, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
    });

    await warteLaeufe(t, srv);
    assert.equal(attrappe.abrufe("conv_ak_ueberlapp"), 1, "nach der Antwort fragt auch kein späterer Lauf das Gespräch vor der Reifezeit noch einmal ab");
    assert.equal(Object.keys(await zeilen(srv)).length, 1, "genau eine Kostenzeile für den Anruf");
  });
});

test("anrufkosten: scheitert die Nachprüfung, bleiben Betrag und vorläufiger Stand, der nächste Lauf versucht es erneut", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = beendeterAnruf({ id: "call_ak_nachpruefung", gespraechId: "conv_ak_nachpruefung" });
  await mitDienst(t, [anruf], async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    attrappe.antworte("conv_ak_nachpruefung", gespraech(ERSTER_BETRAG_USD));
    await srv.uhr.anhalten();
    await setzeZeiten(srv, anruf.id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });
    await warteZeilen(t, srv, (stand) => stand.call_ak_nachpruefung);
    const vorlaeufig = zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, geprueft: false, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD });

    attrappe.antworte("conv_ak_nachpruefung", STOERUNG);
    await srv.uhr.vorstellen(5 * MS_JE_STUNDE);
    await srv.warteBis(t, () => attrappe.abrufe("conv_ak_nachpruefung") >= 3);
    assert.deepEqual((await zeilen(srv)).call_ak_nachpruefung, vorlaeufig, "Status 500 bei der Nachprüfung lässt Betrag und leeres elevenlabs_geprueft_am stehen");
    await srv.warteBis(t, () => kostenMeldungen(srv, anruf.id).length > 0);
    const meldungen = kostenMeldungen(srv, anruf.id);
    assert.ok(
      meldungen.every((meldung) => /\[anrufkosten\] quelle=elevenlabs grund=\S+ call=/.test(meldung)),
      `die gescheiterte Nachprüfung meldet nur ElevenLabs als Quelle, nicht den Speicher: ${meldungen.join("\n")}`,
    );

    attrappe.antworte("conv_ak_nachpruefung", gespraechMitMetadaten({ call_duration_secs: GESPRAECH_61_S }));
    const bisher = attrappe.abrufe("conv_ak_nachpruefung");
    await srv.warteBis(t, () => attrappe.abrufe("conv_ak_nachpruefung") >= bisher + 2);
    assert.deepEqual((await zeilen(srv)).call_ak_nachpruefung, vorlaeufig, "ein unbrauchbarer Betrag bei der Nachprüfung lässt die Zeile vorläufig");

    attrappe.antworte("conv_ak_nachpruefung", gespraech(SPAETERER_BETRAG_USD));
    const danach = await warteZeilen(t, srv, (stand) => stand.call_ak_nachpruefung?.geprueft);
    assert.deepEqual(
      danach.call_ak_nachpruefung,
      zeile(BOOTSTRAP_TENANT_ID, { el: SPAETERER_BETRAG_MIKRO_USD, geprueft: true, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
    );
  });
});

test("anrufkosten: eingehend gilt der Eingangspreis, ohne Annahme und ohne Gespräch steht sofort eine geprüfte Nullzeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anrufe = [
    beendeterAnruf({ id: "call_ak_eingehend", direction: "inbound", to: EIGENE_NUMMER, gespraechId: "conv_ak_eingehend" }),
    beendeterAnruf({ id: "call_ak_nicht_angenommen", angenommen: false }),
    beendeterAnruf({ id: "call_ak_abgewiesen", direction: "inbound", to: EIGENE_NUMMER }),
  ];
  await mitDienst(t, anrufe, async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    attrappe.antworte("conv_ak_eingehend", gespraech(EINGEHEND_BETRAG_USD, GESPRAECH_30_S));
    await srv.uhr.anhalten();
    await setzeZeiten(srv, "call_ak_eingehend", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_30_S });
    await setzeZeiten(srv, "call_ak_nicht_angenommen", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
    await setzeZeiten(srv, "call_ak_abgewiesen", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_45_S });

    const stand = await warteZeilen(t, srv, (z) => z.call_ak_eingehend && z.call_ak_nicht_angenommen && z.call_ak_abgewiesen);
    assert.deepEqual(
      stand.call_ak_eingehend,
      zeile(BOOTSTRAP_TENANT_ID, { el: EINGEHEND_BETRAG_MIKRO_USD, geprueft: false, minuten: 1, telnyx: EINGEHEND_EINE_MINUTE_MIKRO_USD }),
    );
    assert.deepEqual(
      stand.call_ak_nicht_angenommen,
      zeile(BOOTSTRAP_TENANT_ID, { el: 0, geprueft: true, minuten: 0, telnyx: 0 }),
      "ohne Annahme und ohne ElevenLabs-Gespräch: Nullzeile mit sofort gesetztem elevenlabs_geprueft_am",
    );
    assert.deepEqual(
      stand.call_ak_abgewiesen,
      zeile(BOOTSTRAP_TENANT_ID, { el: 0, geprueft: true, minuten: 1, telnyx: EINGEHEND_EINE_MINUTE_MIKRO_USD }),
      "abgewiesener eingehender Anruf mit Ansage: ElevenLabs 0, Telnyx nach Minuten",
    );
    await warteLaeufe(t, srv);
    assert.deepEqual(kostenMeldungen(srv), [], "haben alle fälligen Anrufe ihre Zeile, meldet kein weiterer Lauf eine fehlende Quelle");
    await srv.uhr.vorstellen(5 * MS_JE_STUNDE + MS_JE_MINUTE);
    const geprueft = await warteZeilen(t, srv, (z) => z.call_ak_eingehend?.geprueft);
    assert.deepEqual(
      geprueft.call_ak_eingehend,
      zeile(BOOTSTRAP_TENANT_ID, { el: EINGEHEND_BETRAG_MIKRO_USD, geprueft: true, minuten: 1, telnyx: EINGEHEND_EINE_MINUTE_MIKRO_USD }),
    );
  });
});

test("anrufkosten: scheitert das Ablegen einer Zeile, wird es gemeldet und der nächste fällige Anruf bekommt trotzdem seine Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gesperrt = beendeterAnruf({ id: "call_ak_gesperrt" });
  const frei = beendeterAnruf({ id: "call_ak_frei" });
  await mitDienst(t, [gesperrt, frei], async ({ srv }) => {
    await erwarteTabelle(srv);
    await srv.sql(`ALTER TABLE anruf_kosten ADD CONSTRAINT test_sperre CHECK (call_id <> '${gesperrt.id}')`);
    await srv.uhr.anhalten();
    await setzeZeiten(srv, gesperrt.id, { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });
    await setzeZeiten(srv, frei.id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });

    const stand = await warteZeilen(t, srv, (z) => z.call_ak_frei);
    assert.deepEqual(stand.call_ak_frei, zeile(BOOTSTRAP_TENANT_ID, { el: 0, geprueft: true, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }));
    await warteLaeufe(t, srv);
    assert.equal((await zeilen(srv)).call_ak_gesperrt, undefined, "scheitert das Ablegen, steht für den Anruf keine Zeile");
    assert.match(
      kostenMeldungen(srv, gesperrt.id).join("\n"),
      /\[anrufkosten\] quelle=speicher grund=\S+ call=/,
      "scheitert das Ablegen in der Datenbank, meldet der Lauf quelle=speicher mit Grund und Anruf",
    );
  });
});

const ELEVENLABS_FEHLT = Object.freeze({
  call_ak_el_500: STOERUNG,
  call_ak_el_ohne_betrag: gespraechMitMetadaten({ call_duration_secs: GESPRAECH_61_S }),
  call_ak_el_keine_zahl: gespraechMitMetadaten({ cost_fiat: "0.12", call_duration_secs: GESPRAECH_61_S }),
  call_ak_el_negativ: gespraech(-ERSTER_BETRAG_USD),
  call_ak_el_null_bei_dauer: gespraech(0, GESPRAECH_61_S),
});

const TELNYX_FEHLT = Object.freeze({
  call_ak_tx_unklar: { to: MOBILNUMMER, unklar: "annahme_unklar", gespraechSekunden: GESPRAECH_61_S },
  call_ak_tx_ende_vor_annahme: { to: MOBILNUMMER, unklar: null, gespraechSekunden: -GESPRAECH_30_S },
  call_ak_tx_ohne_preis: { to: NUMMER_OHNE_PREIS, unklar: null, gespraechSekunden: GESPRAECH_61_S },
});

const gespraechVon = (callId) => callId.replace("call_", "conv_");

async function fehlendeQuellenVorbereiten(srv, attrappe) {
  for (const [id, vorgabe] of Object.entries(ELEVENLABS_FEHLT)) attrappe.antworte(gespraechVon(id), vorgabe);
  for (const id of Object.keys(TELNYX_FEHLT)) attrappe.antworte(gespraechVon(id), gespraech(ERSTER_BETRAG_USD));
  attrappe.antworte("conv_ak_null_ohne_dauer", gespraech(0, 0));
  await srv.uhr.anhalten();
  const zeiten = [
    ...Object.keys(ELEVENLABS_FEHLT).map((id) => [id, GESPRAECH_61_S]),
    ...Object.entries(TELNYX_FEHLT).map(([id, { gespraechSekunden }]) => [id, gespraechSekunden]),
    ["call_ak_null_ohne_dauer", GESPRAECH_61_S],
  ];
  for (const [id, gespraechSekunden] of zeiten) await setzeZeiten(srv, id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden });
}

function erwarteLogZeilen(srv) {
  for (const id of Object.keys(ELEVENLABS_FEHLT))
    assert.match(srv.stdout, new RegExp(`\\[anrufkosten\\] quelle=elevenlabs grund=\\S+ call=${id}\\b`));
  for (const id of Object.keys(TELNYX_FEHLT))
    assert.match(srv.stdout, new RegExp(`\\[anrufkosten\\] quelle=telnyx grund=\\S+ call=${id}\\b`));
  const logZeilen = srv.stdout.split("\n").filter((logZeile) => logZeile.includes("[anrufkosten]"));
  assert.ok(logZeilen.every((logZeile) => !/\+\d{6,}/.test(logZeile)), `keine Telefonnummer in den Log-Zeilen: ${logZeilen.join("\n")}`);
}

test("anrufkosten: fehlt ElevenLabs oder Telnyx, steht keine Zeile; liefert ElevenLabs später, steht sie", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anrufe = [
    ...Object.keys(ELEVENLABS_FEHLT).map((id) => beendeterAnruf({ id, gespraechId: gespraechVon(id) })),
    ...Object.entries(TELNYX_FEHLT).map(([id, { unklar, to }]) => beendeterAnruf({ id, to, unklar, gespraechId: gespraechVon(id) })),
    beendeterAnruf({ id: "call_ak_null_ohne_dauer", gespraechId: "conv_ak_null_ohne_dauer" }),
  ];
  await mitDienst(t, anrufe, async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    await fehlendeQuellenVorbereiten(srv, attrappe);
    const mitNull = await warteZeilen(t, srv, (z) => z.call_ak_null_ohne_dauer);
    assert.deepEqual(
      mitNull.call_ak_null_ohne_dauer,
      zeile(BOOTSTRAP_TENANT_ID, { el: 0, geprueft: false, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
      "cost_fiat 0 bei call_duration_secs 0 ist ein gültiger Betrag",
    );
    await srv.warteBis(t, () => Object.keys(ELEVENLABS_FEHLT).every((id) => attrappe.abrufe(gespraechVon(id)) >= 2));
    await warteLaeufe(t, srv);
    const ohneZeile = await zeilen(srv);
    for (const id of [...Object.keys(ELEVENLABS_FEHLT), ...Object.keys(TELNYX_FEHLT)])
      assert.equal(ohneZeile[id], undefined, `${id}: fehlt eine Quelle, steht keine Zeile in anruf_kosten`);
    erwarteLogZeilen(srv);

    for (const id of Object.keys(ELEVENLABS_FEHLT)) attrappe.antworte(gespraechVon(id), gespraech(ERSTER_BETRAG_USD));
    const nachgeholt = await warteZeilen(t, srv, (z) => Object.keys(ELEVENLABS_FEHLT).every((id) => z[id]));
    for (const id of Object.keys(ELEVENLABS_FEHLT))
      assert.deepEqual(
        nachgeholt[id],
        zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, geprueft: false, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
      );
    await warteLaeufe(t, srv);
    const telnyxWeiter = await zeilen(srv);
    for (const id of Object.keys(TELNYX_FEHLT)) assert.equal(telnyxWeiter[id], undefined, `${id}: ohne berechenbares Telnyx bleibt es ohne Zeile`);
  });
});

test("anrufkosten: nach mehr als 72 Stunden keine Zeile und kein Abruf, nach 6 Stunden erstmals gesehen genügt ein Abruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anrufe = [
    beendeterAnruf({ id: "call_ak_alt_ohne_zeile", gespraechId: "conv_ak_alt_ohne_zeile" }),
    beendeterAnruf({ id: "call_ak_alt_vorlaeufig", gespraechId: "conv_ak_alt_vorlaeufig" }),
    beendeterAnruf({ id: "call_ak_spaet_gesehen", gespraechId: "conv_ak_spaet_gesehen" }),
  ];
  await mitDienst(t, anrufe, async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    for (const anruf of anrufe) attrappe.antworte(anruf.elevenlabsConversationId, gespraech(ERSTER_BETRAG_USD));
    await srv.sql(
      "INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd) VALUES ($1, $2, $3, 2, $4)",
      ["call_ak_alt_vorlaeufig", BOOTSTRAP_TENANT_ID, ERSTER_BETRAG_MIKRO_USD, MOBIL_ZWEI_MINUTEN_MIKRO_USD],
    );
    await srv.uhr.anhalten();
    await setzeZeiten(srv, "call_ak_alt_ohne_zeile", { endeVorSekunden: DREIUNDSIEBZIG_STUNDEN_S, gespraechSekunden: GESPRAECH_61_S });
    await setzeZeiten(srv, "call_ak_alt_vorlaeufig", { endeVorSekunden: DREIUNDSIEBZIG_STUNDEN_S, gespraechSekunden: GESPRAECH_61_S });
    await setzeZeiten(srv, "call_ak_spaet_gesehen", { endeVorSekunden: SECHS_STUNDEN_S, gespraechSekunden: GESPRAECH_61_S });

    const stand = await warteZeilen(t, srv, (z) => z.call_ak_spaet_gesehen);
    assert.deepEqual(
      stand.call_ak_spaet_gesehen,
      zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, geprueft: true, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
      "nach mehr als 5 Stunden erstmals gesehen ist die Zeile sofort geprüft",
    );
    await warteLaeufe(t, srv);
    assert.equal(attrappe.abrufe("conv_ak_spaet_gesehen"), 1, "nach mehr als 5 Stunden erstmals gesehen genügt ein Abruf");
    assert.equal(attrappe.abrufe("conv_ak_alt_ohne_zeile"), 0, "Ende vor mehr als 72 Stunden: kein Abruf");
    assert.equal(attrappe.abrufe("conv_ak_alt_vorlaeufig"), 0, "Ende vor mehr als 72 Stunden: keine Nachprüfung");
    const danach = await zeilen(srv);
    assert.equal(danach.call_ak_alt_ohne_zeile, undefined, "Ende vor mehr als 72 Stunden: keine Zeile");
    assert.equal(danach.call_ak_alt_vorlaeufig.geprueft, false);
  });
});
