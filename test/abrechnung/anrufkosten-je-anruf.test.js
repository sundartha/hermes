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
const MS_JE_SEKUNDE = 1000;
const GESPRAECH_PFAD = "/v1/convai/conversations/";
const ALTES_DATUM = "2020-01-01T00:00:00.000Z";
const ECHTE_KOSTEN_MIKRO_CENT = 4321;

const EINE_MINUTE_NACH_ENDE_S = 95;
const ZWEIEINHALB_MINUTEN_NACH_ENDE_S = 150;
const DREI_MINUTEN_NACH_ENDE_S = 180;
const ZWEI_MINUTEN_S = 120;
const SECHS_STUNDEN_S = 6 * 3600;
const SIEBEN_STUNDEN_S = 7 * 3600;
const DREIUNDSIEBZIG_STUNDEN_S = 73 * 3600;

const GESPRAECH_61_S = 61;
const GESPRAECH_30_S = 30;
const GESPRAECH_45_S = 45;

const ERSTER_BETRAG_USD = 0.12;
const HOEHERER_BETRAG_USD = 0.15;
const NIEDRIGERER_BETRAG_USD = 0.1;
const EINGEHEND_BETRAG_USD = 0.05;
const ERSTER_BETRAG_MIKRO_USD = 120_000;
const HOEHERER_BETRAG_MIKRO_USD = 150_000;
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
    telnyx_minuten::float8 AS telnyx_minuten, telnyx_mikro_usd::float8 AS telnyx_mikro_usd
  FROM anruf_kosten ORDER BY call_id`;

function gespraech(costFiat, dauerSekunden = GESPRAECH_61_S, status = "done") {
  return { status: 200, koerper: { status, metadata: { cost_fiat: costFiat, call_duration_secs: dauerSekunden } } };
}

const gespraechMitMetadaten = (metadata) => ({ status: 200, koerper: { status: "done", metadata } });
const mitLoeschfeld = (wert, { status = "done", betrag = ERSTER_BETRAG_USD } = {}) => ({
  status: 200,
  koerper: { status, metadata: { cost_fiat: betrag, call_duration_secs: GESPRAECH_61_S, deletion_settings: { delete_transcript_and_pii: wert } } },
});
const gespraechVon = (callId) => callId.replace("call_", "conv_");
const STOERUNG = Object.freeze({ status: 500, koerper: { detail: "intern" } });
const GELOESCHT = Object.freeze({ status: 200, koerper: {} });
const SCHON_WEG = Object.freeze({ status: 404, koerper: { detail: "not found" } });
const VERBINDUNG_BRICHT_AB = Object.freeze({ abbruch: true });

async function starteElAttrappe() {
  const antworten = new Map();
  const abrufe = new Map();
  const gehalten = new Map();
  const loeschAntworten = new Map();
  const loeschungen = [];
  const beantworteLoeschen = (id, antwort) => {
    const vorgabe = loeschAntworten.get(id) ?? GELOESCHT;
    loeschungen.push({ id, status: vorgabe.status ?? null });
    if (vorgabe.abbruch) return antwort.destroy();
    antwort.writeHead(vorgabe.status, { "content-type": "application/json" });
    return antwort.end(JSON.stringify(vorgabe.koerper));
  };
  const beantworte = (id, antwort, methode) => {
    if (id && methode === "DELETE") return beantworteLoeschen(id, antwort);
    const vorgabe = (id && antworten.get(id)) ?? { status: 404, koerper: {} };
    const koerper = id ? { conversation_id: id, ...vorgabe.koerper } : vorgabe.koerper;
    antwort.writeHead(vorgabe.status, { "content-type": "application/json" });
    return antwort.end(JSON.stringify(koerper));
  };
  const server = http.createServer((anfrage, antwort) => {
    const pfad = new URL(anfrage.url, "http://el.test").pathname;
    const id = pfad.startsWith(GESPRAECH_PFAD) ? decodeURIComponent(pfad.slice(GESPRAECH_PFAD.length)) : null;
    if (anfrage.method === "GET" && id) abrufe.set(id, (abrufe.get(id) ?? 0) + 1);
    if (id && gehalten.has(id)) gehalten.get(id).push(() => beantworte(id, antwort, anfrage.method));
    else beantworte(id, antwort, anfrage.method);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    antworte: (gespraechId, vorgabe) => antworten.set(gespraechId, vorgabe),
    abrufe: (gespraechId) => abrufe.get(gespraechId) ?? 0,
    antworteAufLoeschen: (gespraechId, vorgabe) => loeschAntworten.set(gespraechId, vorgabe),
    loeschungen: (gespraechId) => loeschungen.filter(({ id }) => id === gespraechId).map(({ status }) => status),
    geloeschteGespraeche: () => loeschungen.map(({ id }) => id).sort(),
    wartende: (gespraechId) => gehalten.get(gespraechId)?.length ?? 0,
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
  const dienst = {
    t,
    attrappe,
    srv: null,
    neuStarten: async () => {
      dienst.srv = await dienst.srv.neustart();
    },
  };
  try {
    dienst.srv = await starteHermesAufPglite({
      seed: seedState({ calls: anrufe }),
      env: { ELEVENLABS_API_BASE: attrappe.url, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(TAKT_VORLADEN)}` },
    });
    await lauf(dienst);
  } finally {
    await dienst.srv?.stop();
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

const zeile = (tenantId, { el, minuten, telnyx }) => ({
  tenant_id: tenantId,
  elevenlabs_mikro_usd: el,
  telnyx_minuten: minuten,
  telnyx_mikro_usd: telnyx,
});

const KUNDENSTAND = [
  ["SELECT row_to_json(u)::text AS z FROM usage u WHERE tenant_id = $1", "usage"],
  ["SELECT count(*)::int::text AS z FROM usage_event WHERE tenant_id = $1", "usage_event"],
  ["SELECT id || ':' || coalesce(estimated_cost_cents::text, '-') || ':' || coalesce(actual_cost_micro_cents::text, '-') AS z FROM call WHERE tenant_id = $1 ORDER BY id", "call"],
];

async function kundenstand(srv) {
  const stand = {};
  for (const [abfrage, name] of KUNDENSTAND) stand[name] = (await srv.sql(abfrage, [BOOTSTRAP_TENANT_ID])).rows.map((r) => r.z);
  return stand;
}

test("anrufkosten: ausgehend steht die Kostenzeile 2 bis 3 Minuten nach Ende, danach fragt kein Lauf ElevenLabs noch einmal ab, auch nicht nach 6 Stunden bei geändertem Betrag", { timeout: ZEITGRENZE_MS }, async (t) => {
  const namen = ["hoeher", "niedriger", "gleich"];
  const anrufe = ["zeuge", ...namen, "spaeter"].map((name) => beendeterAnruf({ id: `call_ak_${name}`, gespraechId: `conv_ak_${name}` }));
  await mitDienst(t, anrufe, async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    for (const anruf of anrufe) attrappe.antworte(anruf.elevenlabsConversationId, gespraech(ERSTER_BETRAG_USD));
    await srv.uhr.anhalten();
    await setzeZeiten(srv, "call_ak_spaeter", { endeVorSekunden: ZWEI_MINUTEN_S - SECHS_STUNDEN_S, gespraechSekunden: GESPRAECH_61_S });
    await setzeZeiten(srv, "call_ak_zeuge", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });
    for (const name of namen)
      await setzeZeiten(srv, `call_ak_${name}`, { endeVorSekunden: EINE_MINUTE_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });

    await warteZeilen(t, srv, (stand) => stand.call_ak_zeuge);
    const vorher = await kundenstand(srv);
    const nachEinerMinute = await zeilen(srv);
    for (const name of namen) {
      assert.equal(nachEinerMinute[`call_ak_${name}`], undefined, `1 Minute nach Ende steht für call_ak_${name} noch keine Zeile`);
      assert.equal(attrappe.abrufe(`conv_ak_${name}`), 0, `1 Minute nach Ende fragt der Lauf ElevenLabs für call_ak_${name} nicht ab`);
    }

    await srv.uhr.vorstellen(MS_JE_MINUTE);
    const abgelegt = await warteZeilen(t, srv, (stand) => namen.every((name) => stand[`call_ak_${name}`]));
    const einzigerWert = zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD });
    for (const name of namen) assert.deepEqual(abgelegt[`call_ak_${name}`], einzigerWert);

    attrappe.antworte("conv_ak_hoeher", gespraech(HOEHERER_BETRAG_USD));
    attrappe.antworte("conv_ak_niedriger", gespraech(NIEDRIGERER_BETRAG_USD));
    await srv.uhr.vorstellen(SECHS_STUNDEN_S * MS_JE_SEKUNDE);
    await warteZeilen(t, srv, (stand) => stand.call_ak_spaeter);
    await warteLaeufe(t, srv);
    const nachSechsStunden = await zeilen(srv);
    for (const name of namen) {
      assert.equal(attrappe.abrufe(`conv_ak_${name}`), 1, `nach 6 Stunden bleibt es für call_ak_${name} bei dem einen Abruf bei ElevenLabs`);
      assert.deepEqual(nachSechsStunden[`call_ak_${name}`], einzigerWert, `für call_ak_${name} bleibt der einmal gelesene Betrag stehen`);
    }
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
      call_ak_ueberlapp: zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
    });

    await warteLaeufe(t, srv);
    assert.equal(attrappe.abrufe("conv_ak_ueberlapp"), 1, "nach der Antwort fragt auch kein späterer Lauf das Gespräch noch einmal ab");
    assert.equal(Object.keys(await zeilen(srv)).length, 1, "genau eine Kostenzeile für den Anruf");
  });
});

test("anrufkosten: verarbeitet ElevenLabs das Gespräch noch, zählt dessen Betrag nicht; erst der Betrag des fertigen Gesprächs wird abgelegt, und zwar einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const unfertig = { call_ak_in_arbeit: "processing", call_ak_noch_im_gespraech: "in-progress" };
  const ids = Object.keys(unfertig);
  const anrufe = [...ids, "call_ak_fertig"].map((id) => beendeterAnruf({ id, gespraechId: gespraechVon(id) }));
  await mitDienst(t, anrufe, async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    for (const [id, status] of Object.entries(unfertig)) attrappe.antworte(gespraechVon(id), gespraech(ERSTER_BETRAG_USD, GESPRAECH_61_S, status));
    attrappe.antworte("conv_ak_fertig", gespraech(ERSTER_BETRAG_USD));
    await srv.uhr.anhalten();
    for (const id of ids) await setzeZeiten(srv, id, { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });
    await setzeZeiten(srv, "call_ak_fertig", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });

    await warteZeilen(t, srv, (z) => z.call_ak_fertig);
    await warteLaeufe(t, srv);
    const ohneZeile = await zeilen(srv);
    for (const id of ids) {
      assert.equal(ohneZeile[id], undefined, `${id}: solange das Gespräch bei ElevenLabs den Status ${unfertig[id]} hat, steht keine Kostenzeile`);
      assert.match(kostenMeldungen(srv, id).join("\n"), /\[anrufkosten\] quelle=elevenlabs grund=\S+ call=/, `${id}: der Lauf meldet den fehlenden Betrag`);
    }

    for (const id of ids) attrappe.antworte(gespraechVon(id), gespraech(HOEHERER_BETRAG_USD));
    const nachgeholt = await warteZeilen(t, srv, (z) => ids.every((id) => z[id]));
    const abrufe = ids.map((id) => attrappe.abrufe(gespraechVon(id)));
    for (const id of ids)
      assert.deepEqual(nachgeholt[id], zeile(BOOTSTRAP_TENANT_ID, { el: HOEHERER_BETRAG_MIKRO_USD, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }));
    await warteLaeufe(t, srv);
    assert.deepEqual(ids.map((id) => attrappe.abrufe(gespraechVon(id))), abrufe, "steht die Kostenzeile, fragt kein Lauf ElevenLabs noch einmal ab");
  });
});

test("anrufkosten: ein bei ElevenLabs gescheitertes Gespräch mit Betrag bekommt seine Kostenzeile wie ein geglücktes", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = beendeterAnruf({ id: "call_ak_gescheitert", gespraechId: "conv_ak_gescheitert" });
  await mitDienst(t, [anruf], async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    attrappe.antworte("conv_ak_gescheitert", gespraech(ERSTER_BETRAG_USD, GESPRAECH_61_S, "failed"));
    await srv.uhr.anhalten();
    await setzeZeiten(srv, anruf.id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: GESPRAECH_61_S });
    const stand = await warteZeilen(t, srv, (z) => z.call_ak_gescheitert);
    assert.deepEqual(
      stand.call_ak_gescheitert,
      zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
    );
  });
});

test("anrufkosten: eingehend gilt der Eingangspreis, ohne Annahme und ohne Gespräch steht sofort eine Nullzeile", { timeout: ZEITGRENZE_MS }, async (t) => {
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
      zeile(BOOTSTRAP_TENANT_ID, { el: EINGEHEND_BETRAG_MIKRO_USD, minuten: 1, telnyx: EINGEHEND_EINE_MINUTE_MIKRO_USD }),
    );
    assert.deepEqual(
      stand.call_ak_nicht_angenommen,
      zeile(BOOTSTRAP_TENANT_ID, { el: 0, minuten: 0, telnyx: 0 }),
      "ohne Annahme und ohne ElevenLabs-Gespräch: Nullzeile",
    );
    assert.deepEqual(
      stand.call_ak_abgewiesen,
      zeile(BOOTSTRAP_TENANT_ID, { el: 0, minuten: 1, telnyx: EINGEHEND_EINE_MINUTE_MIKRO_USD }),
      "abgewiesener eingehender Anruf mit Ansage: ElevenLabs 0, Telnyx nach Minuten",
    );
    await warteLaeufe(t, srv);
    assert.deepEqual(kostenMeldungen(srv), [], "haben alle fälligen Anrufe ihre Zeile, meldet kein weiterer Lauf eine fehlende Quelle");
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
    assert.deepEqual(stand.call_ak_frei, zeile(BOOTSTRAP_TENANT_ID, { el: 0, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }));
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
      zeile(BOOTSTRAP_TENANT_ID, { el: 0, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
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
        zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
      );
    await warteLaeufe(t, srv);
    const telnyxWeiter = await zeilen(srv);
    for (const id of Object.keys(TELNYX_FEHLT)) assert.equal(telnyxWeiter[id], undefined, `${id}: ohne berechenbares Telnyx bleibt es ohne Zeile`);
  });
});

test("anrufkosten: nach mehr als 72 Stunden keine Zeile und kein Abruf, nach 6 Stunden erstmals gesehen genügt ein Abruf, mit vorhandener Zeile folgt keiner", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anrufe = [
    beendeterAnruf({ id: "call_ak_alt_ohne_zeile", gespraechId: "conv_ak_alt_ohne_zeile" }),
    beendeterAnruf({ id: "call_ak_mit_zeile", gespraechId: "conv_ak_mit_zeile" }),
    beendeterAnruf({ id: "call_ak_spaet_gesehen", gespraechId: "conv_ak_spaet_gesehen" }),
  ];
  await mitDienst(t, anrufe, async ({ srv, attrappe }) => {
    await erwarteTabelle(srv);
    for (const anruf of anrufe) attrappe.antworte(anruf.elevenlabsConversationId, gespraech(ERSTER_BETRAG_USD));
    await srv.sql(
      "INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd) VALUES ($1, $2, $3, 2, $4)",
      ["call_ak_mit_zeile", BOOTSTRAP_TENANT_ID, ERSTER_BETRAG_MIKRO_USD, MOBIL_ZWEI_MINUTEN_MIKRO_USD],
    );
    await srv.uhr.anhalten();
    await setzeZeiten(srv, "call_ak_alt_ohne_zeile", { endeVorSekunden: DREIUNDSIEBZIG_STUNDEN_S, gespraechSekunden: GESPRAECH_61_S });
    await setzeZeiten(srv, "call_ak_mit_zeile", { endeVorSekunden: SIEBEN_STUNDEN_S, gespraechSekunden: GESPRAECH_61_S });
    await setzeZeiten(srv, "call_ak_spaet_gesehen", { endeVorSekunden: SECHS_STUNDEN_S, gespraechSekunden: GESPRAECH_61_S });

    const stand = await warteZeilen(t, srv, (z) => z.call_ak_spaet_gesehen);
    assert.deepEqual(
      stand.call_ak_spaet_gesehen,
      zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
    );
    await warteLaeufe(t, srv);
    assert.equal(attrappe.abrufe("conv_ak_spaet_gesehen"), 1, "nach 6 Stunden erstmals gesehen genügt ein Abruf");
    assert.equal(attrappe.abrufe("conv_ak_alt_ohne_zeile"), 0, "Ende vor mehr als 72 Stunden: kein Abruf");
    assert.equal(attrappe.abrufe("conv_ak_mit_zeile"), 0, "hat der Anruf schon eine Kostenzeile, fragt der Lauf ElevenLabs auch nach 7 Stunden nicht ab");
    const danach = await zeilen(srv);
    assert.equal(danach.call_ak_alt_ohne_zeile, undefined, "Ende vor mehr als 72 Stunden: keine Zeile");
  });
});

const KOSTENZEILE_61_S = zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD });
const vorKurzemBeendet = (srv, callId, endeVorSekunden = ZWEIEINHALB_MINUTEN_NACH_ENDE_S) =>
  setzeZeiten(srv, callId, { endeVorSekunden, gespraechSekunden: GESPRAECH_61_S });
const warteLoeschungen = ({ t, srv, attrappe }, gespraechId, anzahl = 1) =>
  srv.warteBis(t, () => attrappe.loeschungen(gespraechId).length >= anzahl);

const ZEUGE = "call_gl_zeuge";
const ERNEUT_FAELLIG = `UPDATE call
  SET ended_at = to_char((ended_at::timestamptz - interval '1 millisecond') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  WHERE id = $1`;

async function mitLoeschDienst(t, anrufe, lauf) {
  await mitDienst(t, [...anrufe, beendeterAnruf({ id: ZEUGE })], async (dienst) => {
    await setzeZeiten(dienst.srv, ZEUGE, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
    await warteZeilen(t, dienst.srv, (z) => z[ZEUGE]);
    await lauf(dienst);
  });
}

async function warteGanzenLauf({ t, srv }, zeuge = ZEUGE) {
  for (const lauf of ["ein neuer Lauf", "der nächste, also nach dessen Ende,"]) {
    await srv.sql("DELETE FROM anruf_kosten WHERE call_id = $1", [zeuge]);
    await srv.sql(ERNEUT_FAELLIG, [zeuge]);
    assert.ok(await warteZeilen(t, srv, (z) => z[zeuge]), `${lauf} legt die Zeile des Zeugen an`);
  }
}

test("gespräch löschen: ist das Löschen bei ElevenLabs eingestellt, steht zuerst die Kostenzeile, dann löscht Hermes das Gespräch dort genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = beendeterAnruf({ id: "call_gl_loeschen", gespraechId: "conv_gl_loeschen" });
  await mitLoeschDienst(t, [anruf], async ({ srv, attrappe }) => {
    attrappe.antworte("conv_gl_loeschen", mitLoeschfeld(true));
    const betragFreigeben = attrappe.halte("conv_gl_loeschen");
    await srv.uhr.anhalten();
    await vorKurzemBeendet(srv, anruf.id);
    await srv.warteBis(t, () => attrappe.wartende("conv_gl_loeschen") === 1);
    betragFreigeben();
    const loeschenFreigeben = attrappe.halte("conv_gl_loeschen");

    await srv.warteBis(t, () => attrappe.wartende("conv_gl_loeschen") >= 1);
    assert.equal(attrappe.abrufe("conv_gl_loeschen"), 1, "die zweite Anfrage zum Gespräch ist das DELETE, kein weiterer Abruf");
    assert.deepEqual((await zeilen(srv)).call_gl_loeschen, KOSTENZEILE_61_S, "die Kostenzeile steht, bevor ElevenLabs das Löschen beantwortet");

    loeschenFreigeben();
    await warteLoeschungen({ t, srv, attrappe }, "conv_gl_loeschen");
    await warteGanzenLauf({ t, srv });
    assert.deepEqual(attrappe.loeschungen("conv_gl_loeschen"), [200], "das Gespräch wird genau einmal gelöscht");
    assert.equal(attrappe.abrufe("conv_gl_loeschen"), 1, "nach dem Löschen fragt kein Lauf das Gespräch noch einmal ab");
    assert.deepEqual(kostenMeldungen(srv), [], "gelingt alles, meldet der Lauf nichts");
  });
});

test("gespräch löschen: nur bei genau true am Gespräch wird gelöscht; bei false, fehlendem oder anderem Wert bleibt es bei ElevenLabs liegen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const bleibtLiegen = {
    call_gl_false: mitLoeschfeld(false),
    call_gl_feld_fehlt: mitLoeschfeld(undefined),
    call_gl_einstellungen_fehlen: gespraech(ERSTER_BETRAG_USD),
    call_gl_einstellungen_null: gespraechMitMetadaten({ cost_fiat: ERSTER_BETRAG_USD, call_duration_secs: GESPRAECH_61_S, deletion_settings: null }),
    call_gl_text: mitLoeschfeld("true"),
    call_gl_zahl: mitLoeschfeld(1),
  };
  const antworten = { ...bleibtLiegen, call_gl_true: mitLoeschfeld(true) };
  const ids = Object.keys(antworten);
  await mitLoeschDienst(t, ids.map((id) => beendeterAnruf({ id, gespraechId: gespraechVon(id) })), async ({ srv, attrappe }) => {
    for (const [id, vorgabe] of Object.entries(antworten)) attrappe.antworte(gespraechVon(id), vorgabe);
    await srv.uhr.anhalten();
    for (const id of Object.keys(bleibtLiegen)) await vorKurzemBeendet(srv, id, DREI_MINUTEN_NACH_ENDE_S);
    await vorKurzemBeendet(srv, "call_gl_true");

    const stand = await warteZeilen(t, srv, (z) => ids.every((id) => z[id]));
    for (const id of ids) assert.deepEqual(stand[id], KOSTENZEILE_61_S, `${id}: die Kosten stehen unabhängig vom Löschen`);
    await warteLoeschungen({ t, srv, attrappe }, "conv_gl_true");
    await warteGanzenLauf({ t, srv });
    assert.deepEqual(attrappe.geloeschteGespraeche(), ["conv_gl_true"], "gelöscht wird nur das Gespräch, an dem delete_transcript_and_pii genau true ist");
  });
});

test("gespräch löschen: scheitert das Löschen, meldet es der Lauf und der nächste löscht erneut, ohne den Betrag neu zu lesen; nach Erfolg ist Ruhe", { timeout: ZEITGRENZE_MS }, async (t) => {
  const scheitern = { call_gl_gestoert: STOERUNG, call_gl_ohne_antwort: VERBINDUNG_BRICHT_AB };
  const ids = Object.keys(scheitern);
  await mitLoeschDienst(t, ids.map((id) => beendeterAnruf({ id, gespraechId: gespraechVon(id) })), async ({ srv, attrappe }) => {
    for (const id of ids) {
      attrappe.antworte(gespraechVon(id), mitLoeschfeld(true));
      attrappe.antworteAufLoeschen(gespraechVon(id), scheitern[id]);
    }
    await srv.uhr.anhalten();
    for (const id of ids) await vorKurzemBeendet(srv, id);

    await warteZeilen(t, srv, (z) => ids.every((id) => z[id]));
    for (const id of ids) attrappe.antworte(gespraechVon(id), mitLoeschfeld(true, { betrag: HOEHERER_BETRAG_USD }));
    for (const id of ids) {
      await warteLoeschungen({ t, srv, attrappe }, gespraechVon(id), 2);
      await srv.warteBis(t, () => kostenMeldungen(srv, id).length >= 1);
    }
    assert.match(
      kostenMeldungen(srv, "call_gl_gestoert").join("\n"),
      /\[anrufkosten\] quelle=elevenlabs grund=\S*500\S* call=/,
      "die Meldung nennt Quelle, Grund mit Status und Anruf",
    );
    assert.match(
      kostenMeldungen(srv, "call_gl_ohne_antwort").join("\n"),
      /\[anrufkosten\] quelle=elevenlabs grund=\S*ohne_antwort call=/,
      "ohne Antwort nennt die Meldung Quelle, ohne_antwort als Grund (so steht es in der Alarmanleitung) und Anruf",
    );

    const gelungen = (id) => attrappe.loeschungen(gespraechVon(id)).filter((status) => status === 200).length;
    for (const id of ids) attrappe.antworteAufLoeschen(gespraechVon(id), GELOESCHT);
    await srv.warteBis(t, () => ids.every((id) => gelungen(id) >= 1));
    await warteGanzenLauf({ t, srv });
    const stand = await zeilen(srv);
    for (const id of ids) {
      assert.equal(gelungen(id), 1, `${id}: nach dem gelungenen Löschen folgt kein weiteres`);
      assert.equal(attrappe.abrufe(gespraechVon(id)), 1, `${id}: für das Löschen wird das Gespräch nicht noch einmal gelesen`);
      assert.deepEqual(stand[id], KOSTENZEILE_61_S, `${id}: der gespeicherte Betrag bleibt gleich`);
    }
  });
});

test("gespräch löschen: ist das Gespräch bei ElevenLabs schon weg (404), gilt es als gelöscht, ohne Wiederholung und ohne Fehlermeldung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = beendeterAnruf({ id: "call_gl_schon_weg", gespraechId: "conv_gl_schon_weg" });
  await mitLoeschDienst(t, [anruf], async ({ srv, attrappe }) => {
    attrappe.antworte("conv_gl_schon_weg", mitLoeschfeld(true));
    attrappe.antworteAufLoeschen("conv_gl_schon_weg", SCHON_WEG);
    await srv.uhr.anhalten();
    await vorKurzemBeendet(srv, anruf.id);

    await warteLoeschungen({ t, srv, attrappe }, "conv_gl_schon_weg");
    await warteGanzenLauf({ t, srv });
    assert.deepEqual(attrappe.loeschungen("conv_gl_schon_weg"), [404], "nach 404 folgt kein weiterer Löschversuch");
    assert.deepEqual(kostenMeldungen(srv), [], "ein schon fehlendes Gespräch ist kein Fehler");
  });
});

test("gespräch löschen: startet Hermes nach einem gescheiterten Löschen neu, löscht der nächste Lauf das Gespräch trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = beendeterAnruf({ id: "call_gl_neustart", gespraechId: "conv_gl_neustart" });
  await mitLoeschDienst(t, [anruf], async (dienst) => {
    const { attrappe } = dienst;
    attrappe.antworte("conv_gl_neustart", mitLoeschfeld(true));
    attrappe.antworteAufLoeschen("conv_gl_neustart", STOERUNG);
    await vorKurzemBeendet(dienst.srv, anruf.id);
    await warteLoeschungen(dienst, "conv_gl_neustart");

    await dienst.neuStarten();
    attrappe.antworteAufLoeschen("conv_gl_neustart", GELOESCHT);
    await dienst.srv.warteBis(t, () => attrappe.loeschungen("conv_gl_neustart").includes(GELOESCHT.status));
    assert.equal(attrappe.abrufe("conv_gl_neustart"), 1, "der Betrag wird auch nach dem Neustart nicht neu gelesen");
    assert.deepEqual((await zeilen(dienst.srv)).call_gl_neustart, KOSTENZEILE_61_S);
  });
});

test("gespräch löschen: ohne gespeicherte Kosten bleibt das Gespräch bei ElevenLabs, ob Betrag unbrauchbar, Speichern gescheitert oder Gespräch nicht fertig", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ohneKosten = {
    call_gl_betrag_fehlt: mitLoeschfeld(true, { betrag: null }),
    call_gl_nicht_speicherbar: mitLoeschfeld(true),
    call_gl_in_arbeit: mitLoeschfeld(true, { status: "processing" }),
  };
  const ids = Object.keys(ohneKosten);
  const anrufe = [...ids, "call_gl_mit_kosten"].map((id) => beendeterAnruf({ id, gespraechId: gespraechVon(id) }));
  await mitLoeschDienst(t, anrufe, async ({ srv, attrappe }) => {
    await srv.sql("ALTER TABLE anruf_kosten ADD CONSTRAINT test_sperre CHECK (call_id <> 'call_gl_nicht_speicherbar')");
    for (const id of ids) attrappe.antworte(gespraechVon(id), ohneKosten[id]);
    attrappe.antworte("conv_gl_mit_kosten", mitLoeschfeld(true));
    await srv.uhr.anhalten();
    for (const id of ids) await vorKurzemBeendet(srv, id, DREI_MINUTEN_NACH_ENDE_S);
    await vorKurzemBeendet(srv, "call_gl_mit_kosten");

    await warteLoeschungen({ t, srv, attrappe }, "conv_gl_mit_kosten");
    await warteGanzenLauf({ t, srv });
    assert.deepEqual(Object.keys(await zeilen(srv)), ["call_gl_mit_kosten", ZEUGE], "Voraussetzung: außer dem Zeugen hat nur ein Anruf gespeicherte Kosten");
    assert.deepEqual(attrappe.geloeschteGespraeche(), ["conv_gl_mit_kosten"], "gelöscht wird nur das Gespräch, dessen Kosten gespeichert sind");
  });
});

test("gespräch löschen: scheitert das Löschen dauerhaft, versucht es Hermes ab 72 Stunden nach Anrufende nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anrufe = [beendeterAnruf({ id: "call_gl_dauerhaft", gespraechId: "conv_gl_dauerhaft" }), beendeterAnruf({ id: "call_gl_spaeter" })];
  await mitLoeschDienst(t, anrufe, async ({ srv, attrappe }) => {
    attrappe.antworte("conv_gl_dauerhaft", mitLoeschfeld(true));
    attrappe.antworteAufLoeschen("conv_gl_dauerhaft", STOERUNG);
    await srv.uhr.anhalten();
    await setzeZeiten(srv, "call_gl_spaeter", {
      endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S - DREIUNDSIEBZIG_STUNDEN_S,
      gespraechSekunden: GESPRAECH_61_S,
    });
    await vorKurzemBeendet(srv, "call_gl_dauerhaft");
    await warteLoeschungen({ t, srv, attrappe }, "conv_gl_dauerhaft", 2);

    await srv.uhr.vorstellen(DREIUNDSIEBZIG_STUNDEN_S * MS_JE_SEKUNDE);
    await warteZeilen(t, srv, (z) => z.call_gl_spaeter);
    const versuche = attrappe.loeschungen("conv_gl_dauerhaft").length;
    await warteGanzenLauf({ t, srv }, "call_gl_spaeter");
    assert.equal(attrappe.loeschungen("conv_gl_dauerhaft").length, versuche, "73 Stunden nach Anrufende folgt kein Löschversuch mehr");
  });
});
