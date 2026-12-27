import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { GELOESCHT, gespraech, starteElAttrappe } from "./elevenlabs-gespraeche-attrappe.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const UEBERLAPPENDE_TAKTE = 5;
const TESTBEGINN_MS = Date.parse("2026-03-02T10:00:00.000Z");
const ZEUGE = "call_zeuge_";
const ZWEITER_KUNDE = "t_zweiter_kunde";
const MS_JE_MINUTE = 60_000;
const MS_JE_SEKUNDE = 1000;
const ECHTE_KOSTEN_MIKRO_CENT = 4321;

const EINE_MINUTE_NACH_ENDE_S = 61;
const ZWEI_MINUTEN_NACH_ENDE_S = 120;
const ZWEIEINHALB_MINUTEN_NACH_ENDE_S = 150;
const DREI_MINUTEN_NACH_ENDE_S = 180;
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

const ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    answered_at, ended_at, billed_at, max_duration_s, provider, elevenlabs_conversation_id, answered_unclear_reason, actual_cost_micro_cents)
  VALUES ($1, $2, 'tok_' || $1, $3, 'completed', '+15005550006', $4, 'Termin vereinbaren', $5, $6, $7, $7, 600, 'telnyx', $8, $9, $10)`;

const ZEILEN_LESEN = `SELECT call_id, tenant_id, elevenlabs_mikro_usd::float8 AS elevenlabs_mikro_usd,
    telnyx_minuten::float8 AS telnyx_minuten, telnyx_mikro_usd::float8 AS telnyx_mikro_usd
  FROM anruf_kosten ORDER BY call_id`;

const gespraechMitMetadaten = (metadata) => ({ status: 200, koerper: { status: "done", metadata } });
const mitLoeschfeld = (wert, { status = "done", betrag = ERSTER_BETRAG_USD } = {}) => ({
  status: 200,
  koerper: { status, metadata: { cost_fiat: betrag, call_duration_secs: GESPRAECH_61_S, deletion_settings: { delete_transcript_and_pii: wert } } },
});
const gespraechVon = (callId) => callId.replace("call_", "conv_");
const STOERUNG = Object.freeze({ status: 500, koerper: { detail: "intern" } });
const SCHON_WEG = Object.freeze({ status: 404, koerper: { detail: "not found" } });
const VERBINDUNG_BRICHT_AB = Object.freeze({ abbruch: true });

async function legeBeendetenAnrufAn(
  srv,
  jetztMs,
  { id, tenantId = BOOTSTRAP_TENANT_ID, endeVorSekunden, gespraechSekunden = GESPRAECH_61_S, direction = "outbound", to = MOBILNUMMER, gespraechId = gespraechVon(id), unklar = null },
) {
  const endeMs = jetztMs - endeVorSekunden * MS_JE_SEKUNDE;
  const ende = new Date(endeMs).toISOString();
  const annahme = gespraechSekunden === null ? null : new Date(endeMs - gespraechSekunden * MS_JE_SEKUNDE).toISOString();
  await srv.sql(ANRUF_ANLEGEN, [id, tenantId, direction, to, annahme ?? ende, annahme, ende, gespraechId, unklar, ECHTE_KOSTEN_MIKRO_CENT]);
}

async function starteDienst() {
  const attrappe = await starteElAttrappe();
  let srv;
  let jetztMs = TESTBEGINN_MS;
  let laeufe = 0;
  const uhrStellen = () => srv.uhr.stellen(new Date(jetztMs).toISOString());
  const beendeterAnruf = (id, angaben) => legeBeendetenAnrufAn(srv, jetztMs, { id, ...angaben });
  const beginneLauf = async () => {
    laeufe += 1;
    const zuletztBeendeterAnruf = `${ZEUGE}${laeufe}`;
    await beendeterAnruf(zuletztBeendeterAnruf, { endeVorSekunden: ZWEI_MINUTEN_NACH_ENDE_S, gespraechSekunden: null, gespraechId: null });
    starteMinutenlauf(srv);
    return zuletztBeendeterAnruf;
  };
  const bisAlleFaelligenDurchSind = (t, zuletztBeendeterAnruf) => srv.warteBis(t, async () => (await zeilen(srv))[zuletztBeendeterAnruf]);
  const beenden = async () => {
    await srv?.stop();
    await attrappe.close();
  };
  try {
    srv = await starteHermesAufPglite({ env: { ELEVENLABS_API_BASE: attrappe.url, ...MINUTENTAKT_AUF_SIGNAL } });
    await uhrStellen();
  } catch (fehler) {
    await beenden();
    throw fehler;
  }
  return {
    attrappe,
    get srv() {
      return srv;
    },
    beendeterAnruf,
    beginneLauf,
    bisAlleFaelligenDurchSind,
    beenden,
    einLauf: async (t) => {
      await bisAlleFaelligenDurchSind(t, await beginneLauf());
      return zeilen(srv);
    },
    uhrVorstellen: async (ms) => {
      jetztMs += ms;
      await uhrStellen();
    },
    neuStarten: async () => {
      srv = await srv.neustart();
      await uhrStellen();
    },
    warteAufElevenLabs: (t, bedingung) => srv.warteBis(t, bedingung, [attrappe.ereignisse]),
    warteAufMeldung: (t, callId, muster) => srv.warteBis(t, () => kostenMeldungen(srv, callId).some((meldung) => muster.test(meldung))),
  };
}

let gemeinsam;

before(async () => {
  gemeinsam = await starteDienst();
}, { timeout: ZEITGRENZE_MS });

after(() => gemeinsam?.beenden());

async function zeilen(srv) {
  const { rows } = await srv.sql(ZEILEN_LESEN);
  return Object.fromEntries(rows.map(({ call_id: callId, ...werte }) => [callId, werte]));
}

const kostenMeldungen = (srv, callId) =>
  srv.stdout.split("\n").filter((logZeile) => logZeile.includes("[anrufkosten] quelle=") && logZeile.endsWith(` call=${callId}`));

const meldungstexte = (srv, callId) => kostenMeldungen(srv, callId).map((logZeile) => logZeile.slice(logZeile.indexOf("[anrufkosten]")));

let laeufeMitMeldungen = 0;

async function einLaufMitAllenMeldungen(dienst, t) {
  laeufeMitMeldungen += 1;
  const zuletztGemeldet = `call_ak_zuletzt_gemeldet_${laeufeMitMeldungen}`;
  dienst.attrappe.antworte(gespraechVon(zuletztGemeldet), STOERUNG);
  await dienst.beendeterAnruf(zuletztGemeldet, { endeVorSekunden: ZWEI_MINUTEN_NACH_ENDE_S + 1 });
  const stand = await dienst.einLauf(t);
  await dienst.warteAufMeldung(t, zuletztGemeldet, /quelle=elevenlabs/);
  return stand;
}

const zeile = (tenantId, { el, minuten, telnyx }) => ({
  tenant_id: tenantId,
  elevenlabs_mikro_usd: el,
  telnyx_minuten: minuten,
  telnyx_mikro_usd: telnyx,
});

const KUNDENSTAND = [
  ["SELECT row_to_json(u)::text AS z FROM usage u WHERE tenant_id = $1", "usage"],
  ["SELECT count(*)::int::text AS z FROM usage_event WHERE tenant_id = $1", "usage_event"],
  [`SELECT id || ':' || coalesce(estimated_cost_cents::text, '-') || ':' || coalesce(actual_cost_micro_cents::text, '-') AS z FROM call WHERE tenant_id = $1 AND id NOT LIKE '${ZEUGE}%' ORDER BY id`, "call"],
];

async function kundenstand(srv) {
  const stand = {};
  for (const [abfrage, name] of KUNDENSTAND) stand[name] = (await srv.sql(abfrage, [BOOTSTRAP_TENANT_ID])).rows.map((r) => r.z);
  return stand;
}

const KOSTENZEILE_61_S = zeile(BOOTSTRAP_TENANT_ID, { el: ERSTER_BETRAG_MIKRO_USD, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD });
const KOSTENZEILE_61_S_HOEHER = { ...KOSTENZEILE_61_S, elevenlabs_mikro_usd: HOEHERER_BETRAG_MIKRO_USD };

test("anrufkosten: ausgehend steht die Kostenzeile ab 2 Minuten nach Ende, danach fragt kein Lauf ElevenLabs noch einmal ab, auch nicht nach 6 Stunden bei geändertem Betrag", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  const ids = ["call_ak_hoeher", "call_ak_niedriger", "call_ak_gleich"];
  for (const id of ids) {
    attrappe.antworte(gespraechVon(id), gespraech(ERSTER_BETRAG_USD));
    await gemeinsam.beendeterAnruf(id, { endeVorSekunden: EINE_MINUTE_NACH_ENDE_S });
  }
  const vorher = await kundenstand(srv);

  const nachEinerMinute = await gemeinsam.einLauf(t);
  for (const id of ids) {
    assert.equal(nachEinerMinute[id], undefined, `1 Minute nach Ende steht für ${id} noch keine Zeile`);
    assert.equal(attrappe.abrufe(gespraechVon(id)), 0, `1 Minute nach Ende fragt der Lauf ElevenLabs für ${id} nicht ab`);
  }

  await gemeinsam.uhrVorstellen(MS_JE_MINUTE);
  const abgelegt = await gemeinsam.einLauf(t);
  for (const id of ids) assert.deepEqual(abgelegt[id], KOSTENZEILE_61_S, `2 Minuten nach Ende steht die Kostenzeile für ${id}`);

  attrappe.antworte("conv_ak_hoeher", gespraech(HOEHERER_BETRAG_USD));
  attrappe.antworte("conv_ak_niedriger", gespraech(NIEDRIGERER_BETRAG_USD));
  await gemeinsam.uhrVorstellen(SECHS_STUNDEN_S * MS_JE_SEKUNDE);
  const nachSechsStunden = await gemeinsam.einLauf(t);
  for (const id of ids) {
    assert.equal(attrappe.abrufe(gespraechVon(id)), 1, `nach 6 Stunden bleibt es für ${id} bei dem einen Abruf bei ElevenLabs`);
    assert.deepEqual(nachSechsStunden[id], KOSTENZEILE_61_S, `für ${id} bleibt der einmal gelesene Betrag stehen`);
  }
  assert.deepEqual(await kundenstand(srv), vorher, "Nutzung, Kostendecke und Kostenspalten des Anrufs bleiben unverändert");
});

test("anrufkosten: antwortet ElevenLabs langsam, fragt kein überlappender Lauf dasselbe Gespräch ein zweites Mal ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  const id = "call_ak_ueberlapp";
  attrappe.antworte("conv_ak_ueberlapp", gespraech(ERSTER_BETRAG_USD));
  const freigeben = attrappe.halte("conv_ak_ueberlapp");
  t.after(freigeben);
  await gemeinsam.beendeterAnruf(id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });

  const zeuge = await gemeinsam.beginneLauf();
  await gemeinsam.warteAufElevenLabs(t, () => attrappe.wartende("conv_ak_ueberlapp") >= 1);
  for (let takt = 0; takt < UEBERLAPPENDE_TAKTE; takt += 1) {
    starteMinutenlauf(srv);
    assert.equal((await abrufMitFrist(`${srv.localUrl}/api/calls/${id}`)).status, HTTP_OK);
  }
  assert.equal(attrappe.abrufe("conv_ak_ueberlapp"), 1, "solange ElevenLabs noch antwortet, fragt kein weiterer Lauf dasselbe Gespräch ab");

  freigeben();
  await gemeinsam.bisAlleFaelligenDurchSind(t, zeuge);
  assert.deepEqual((await zeilen(srv))[id], KOSTENZEILE_61_S);

  await gemeinsam.einLauf(t);
  assert.equal(attrappe.abrufe("conv_ak_ueberlapp"), 1, "nach der Antwort fragt auch kein späterer Lauf das Gespräch noch einmal ab");
});

test("anrufkosten: verarbeitet ElevenLabs das Gespräch noch, zählt dessen Betrag nicht; erst der Betrag des fertigen Gesprächs wird abgelegt, und zwar einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = gemeinsam;
  const unfertig = { call_ak_in_arbeit: "processing", call_ak_noch_im_gespraech: "in-progress" };
  const ids = Object.keys(unfertig);
  for (const [id, status] of Object.entries(unfertig)) {
    attrappe.antworte(gespraechVon(id), gespraech(ERSTER_BETRAG_USD, GESPRAECH_61_S, status));
    await gemeinsam.beendeterAnruf(id, { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S });
  }

  const ohneZeile = await gemeinsam.einLauf(t);
  for (const id of ids) {
    assert.equal(ohneZeile[id], undefined, `${id}: solange das Gespräch bei ElevenLabs den Status ${unfertig[id]} hat, steht keine Kostenzeile`);
    await gemeinsam.warteAufMeldung(t, id, /\[anrufkosten\] quelle=elevenlabs grund=\S+ call=/);
  }

  for (const id of ids) attrappe.antworte(gespraechVon(id), gespraech(HOEHERER_BETRAG_USD));
  const nachgeholt = await gemeinsam.einLauf(t);
  for (const id of ids) assert.deepEqual(nachgeholt[id], KOSTENZEILE_61_S_HOEHER);
  await gemeinsam.einLauf(t);
  for (const id of ids)
    assert.equal(attrappe.abrufe(gespraechVon(id)), 2, `${id}: ein Abruf vor und einer nach dem Fertigwerden; steht die Kostenzeile, fragt kein Lauf ElevenLabs noch einmal ab`);
});

test("anrufkosten: ein bei ElevenLabs gescheitertes Gespräch mit Betrag bekommt seine Kostenzeile wie ein geglücktes", { timeout: ZEITGRENZE_MS }, async (t) => {
  gemeinsam.attrappe.antworte("conv_ak_gescheitert", gespraech(ERSTER_BETRAG_USD, GESPRAECH_61_S, "failed"));
  await gemeinsam.beendeterAnruf("call_ak_gescheitert", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
  assert.deepEqual((await gemeinsam.einLauf(t)).call_ak_gescheitert, KOSTENZEILE_61_S);
});

test("anrufkosten: eingehend gilt der Eingangspreis, ohne Annahme und ohne Gespräch steht sofort eine Nullzeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  const eingehend = { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, direction: "inbound", to: EIGENE_NUMMER };
  attrappe.antworte("conv_ak_eingehend", gespraech(EINGEHEND_BETRAG_USD, GESPRAECH_30_S));
  await gemeinsam.beendeterAnruf("call_ak_eingehend", { ...eingehend, gespraechSekunden: GESPRAECH_30_S });
  await gemeinsam.beendeterAnruf("call_ak_nicht_angenommen", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechSekunden: null, gespraechId: null });
  await gemeinsam.beendeterAnruf("call_ak_abgewiesen", { ...eingehend, gespraechSekunden: GESPRAECH_45_S, gespraechId: null });

  const stand = await gemeinsam.einLauf(t);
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
  await gemeinsam.einLauf(t);
  for (const id of ["call_ak_eingehend", "call_ak_nicht_angenommen", "call_ak_abgewiesen"])
    assert.deepEqual(kostenMeldungen(srv, id), [], `${id} hat seine Zeile, also meldet kein Lauf eine fehlende Quelle`);
});

test("anrufkosten: haben zwei Kunden je einen beendeten Anruf, bekommt jeder genau seine Kosten in der richtigen Höhe", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  await srv.sql("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [ZWEITER_KUNDE]);
  attrappe.antworte("conv_zk_erster", gespraech(ERSTER_BETRAG_USD));
  attrappe.antworte("conv_zk_zweiter", gespraech(EINGEHEND_BETRAG_USD, GESPRAECH_30_S));
  await gemeinsam.beendeterAnruf("call_zk_erster", { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S });
  await gemeinsam.beendeterAnruf("call_zk_zweiter", {
    tenantId: ZWEITER_KUNDE,
    endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S,
    direction: "inbound",
    to: EIGENE_NUMMER,
    gespraechSekunden: GESPRAECH_30_S,
  });

  await gemeinsam.beginneLauf();
  const bearbeitet = async (id) => (await zeilen(srv))[id] !== undefined || kostenMeldungen(srv, id).length > 0;
  await srv.warteBis(t, async () => (await bearbeitet("call_zk_erster")) && (await bearbeitet("call_zk_zweiter")));

  const stand = await zeilen(srv);
  assert.deepEqual(stand.call_zk_erster, KOSTENZEILE_61_S, "erster Kunde: 61 Sekunden ausgehend zu einer Mobilnummer, 0,12 USD bei ElevenLabs");
  assert.deepEqual(
    stand.call_zk_zweiter,
    zeile(ZWEITER_KUNDE, { el: EINGEHEND_BETRAG_MIKRO_USD, minuten: 1, telnyx: EINGEHEND_EINE_MINUTE_MIKRO_USD }),
    "zweiter Kunde: 30 Sekunden eingehend, 0,05 USD bei ElevenLabs",
  );
});

async function mitSpeichersperre(srv, callId, ablauf) {
  await srv.sql(`ALTER TABLE anruf_kosten ADD CONSTRAINT test_sperre CHECK (call_id <> '${callId}')`);
  try {
    await ablauf();
  } finally {
    await srv.sql("ALTER TABLE anruf_kosten DROP CONSTRAINT test_sperre");
  }
}

test("anrufkosten: scheitert das Ablegen einer Zeile, wird es gemeldet und der nächste fällige Anruf bekommt trotzdem seine Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = gemeinsam;
  await mitSpeichersperre(srv, "call_ak_gesperrt", async () => {
    await gemeinsam.beendeterAnruf("call_ak_gesperrt", { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S, gespraechId: null });
    await gemeinsam.beendeterAnruf("call_ak_frei", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, gespraechId: null });

    const stand = await gemeinsam.einLauf(t);
    assert.deepEqual(stand.call_ak_frei, zeile(BOOTSTRAP_TENANT_ID, { el: 0, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }));
    assert.equal(stand.call_ak_gesperrt, undefined, "scheitert das Ablegen, steht für den Anruf keine Zeile");
    await gemeinsam.warteAufMeldung(t, "call_ak_gesperrt", /\[anrufkosten\] quelle=speicher grund=\S+ call=/);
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
  call_ak_tx_unklar: { unklar: "annahme_unklar" },
  call_ak_tx_ende_vor_annahme: { gespraechSekunden: -GESPRAECH_30_S },
  call_ak_tx_ohne_preis: { to: NUMMER_OHNE_PREIS },
});
const TELNYX_MELDUNG = Object.freeze({
  call_ak_tx_unklar: "[anrufkosten] quelle=telnyx grund=annahme_unklar call=call_ak_tx_unklar",
  call_ak_tx_ende_vor_annahme: "[anrufkosten] quelle=telnyx grund=zeiten_unbrauchbar call=call_ak_tx_ende_vor_annahme",
  call_ak_tx_ohne_preis: "[anrufkosten] quelle=telnyx grund=kein_minutenpreis call=call_ak_tx_ohne_preis",
});

const ohneElevenLabs = Object.keys(ELEVENLABS_FEHLT);
const ohneTelnyx = Object.keys(TELNYX_FEHLT);

async function legeAnrufeMitFehlenderQuelleAn() {
  const { attrappe } = gemeinsam;
  for (const [id, vorgabe] of Object.entries(ELEVENLABS_FEHLT)) attrappe.antworte(gespraechVon(id), vorgabe);
  for (const id of ohneTelnyx) attrappe.antworte(gespraechVon(id), gespraech(ERSTER_BETRAG_USD));
  attrappe.antworte("conv_ak_null_ohne_dauer", gespraech(0, 0));
  for (const id of [...ohneElevenLabs, "call_ak_null_ohne_dauer"])
    await gemeinsam.beendeterAnruf(id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
  for (const [id, angaben] of Object.entries(TELNYX_FEHLT))
    await gemeinsam.beendeterAnruf(id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S, ...angaben });
}

function pruefeOhneRufnummern(srv) {
  const logZeilen = srv.stdout.split("\n").filter((logZeile) => logZeile.includes("[anrufkosten]"));
  assert.ok(logZeilen.every((logZeile) => !/\+\d{6,}/.test(logZeile)), `keine Telefonnummer in den Log-Zeilen: ${logZeilen.join("\n")}`);
}

test("anrufkosten: fehlt ElevenLabs oder Telnyx, steht keine Zeile; liefert ElevenLabs später, steht sie, unbestimmbare Telnyx-Kosten werden nur einmal gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  await legeAnrufeMitFehlenderQuelleAn();

  await gemeinsam.einLauf(t);
  const ohneZeile = await gemeinsam.einLauf(t);
  assert.deepEqual(
    ohneZeile.call_ak_null_ohne_dauer,
    zeile(BOOTSTRAP_TENANT_ID, { el: 0, minuten: 2, telnyx: MOBIL_ZWEI_MINUTEN_MIKRO_USD }),
    "cost_fiat 0 bei call_duration_secs 0 ist ein gültiger Betrag",
  );
  for (const id of [...ohneElevenLabs, ...ohneTelnyx]) assert.equal(ohneZeile[id], undefined, `${id}: fehlt eine Quelle, steht keine Zeile in anruf_kosten`);
  for (const id of ohneElevenLabs) {
    assert.equal(attrappe.abrufe(gespraechVon(id)), 2, `${id}: ohne Betrag fragt jeder Lauf ElevenLabs erneut`);
    await gemeinsam.warteAufMeldung(t, id, /\[anrufkosten\] quelle=elevenlabs grund=\S+ call=/);
  }
  for (const id of ohneTelnyx) await gemeinsam.warteAufMeldung(t, id, /\[anrufkosten\] quelle=telnyx grund=\S+ call=/);
  pruefeOhneRufnummern(srv);

  for (const id of ohneElevenLabs) attrappe.antworte(gespraechVon(id), gespraech(ERSTER_BETRAG_USD));
  const nachgeholt = await einLaufMitAllenMeldungen(gemeinsam, t);
  for (const id of ohneElevenLabs) assert.deepEqual(nachgeholt[id], KOSTENZEILE_61_S, `${id}: liefert ElevenLabs den Betrag später, steht die Zeile`);
  for (const id of ohneTelnyx) assert.equal(nachgeholt[id], undefined, `${id}: ohne berechenbares Telnyx bleibt es ohne Zeile`);
  for (const id of ohneTelnyx) assert.deepEqual(meldungstexte(srv, id), [TELNYX_MELDUNG[id]], `${id}: nach drei Läufen steht genau eine Meldung im Protokoll`);
});

test("anrufkosten: ein Anruf ohne Minutenpreis, der schon gemeldet ist, wird auch nach einem Neustart von Hermes nicht noch einmal gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const dienst = await starteDienst();
  try {
    await dienst.beendeterAnruf("call_ak_vor_neustart", { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S, to: NUMMER_OHNE_PREIS });
    await einLaufMitAllenMeldungen(dienst, t);
    assert.deepEqual(
      meldungstexte(dienst.srv, "call_ak_vor_neustart"),
      ["[anrufkosten] quelle=telnyx grund=kein_minutenpreis call=call_ak_vor_neustart"],
      "Voraussetzung: vor dem Neustart ist der Anruf gemeldet",
    );

    await dienst.neuStarten();
    const stand = await einLaufMitAllenMeldungen(dienst, t);
    assert.deepEqual(meldungstexte(dienst.srv, "call_ak_vor_neustart"), [], "nach dem Neustart folgt keine weitere Meldung");
    assert.equal(stand.call_ak_vor_neustart, undefined, "ohne Preis steht keine Kostenzeile");
  } finally {
    await dienst.beenden();
  }
});

test("anrufkosten: gibt es für einen abgelegten Anruf später einen Minutenpreis, bekommt er seine Kostenzeile, auch wenn ElevenLabs zuerst scheitert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  const id = "call_ak_preis_spaeter";
  attrappe.antworte("conv_ak_preis_spaeter", STOERUNG);
  await gemeinsam.beendeterAnruf(id, { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S, to: NUMMER_OHNE_PREIS });
  for (let lauf = 0; lauf < 2; lauf += 1) await einLaufMitAllenMeldungen(gemeinsam, t);
  assert.deepEqual(
    meldungstexte(srv, id),
    ["[anrufkosten] quelle=telnyx grund=kein_minutenpreis call=call_ak_preis_spaeter"],
    "Voraussetzung: nach zwei Läufen ist der Anruf abgelegt und einmal gemeldet",
  );

  await srv.sql("UPDATE call SET to_e164 = $2 WHERE id = $1", [id, MOBILNUMMER]);
  for (let lauf = 0; lauf < 2; lauf += 1)
    assert.equal((await gemeinsam.einLauf(t))[id], undefined, "solange ElevenLabs gestört ist, steht keine Kostenzeile");
  assert.equal(attrappe.abrufe("conv_ak_preis_spaeter"), 2, "mit Preis fragt jeder Lauf ElevenLabs erneut");

  attrappe.antworte("conv_ak_preis_spaeter", gespraech(ERSTER_BETRAG_USD));
  assert.deepEqual((await gemeinsam.einLauf(t))[id], KOSTENZEILE_61_S, "61 Sekunden zu einer Mobilnummer: 2 Minuten, 80.200 Mikro-USD bei Telnyx");
});

async function mitVermerksperre(srv, callId, ablauf) {
  await srv.sql(`CREATE FUNCTION test_vermerksperre() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'test: Vermerk gestoert'; END $$`);
  await srv.sql(`CREATE TRIGGER test_vermerksperre BEFORE UPDATE ON call FOR EACH ROW
    WHEN (NEW.id = '${callId}') EXECUTE FUNCTION test_vermerksperre()`);
  try {
    await ablauf();
  } finally {
    await srv.sql("DROP TRIGGER test_vermerksperre ON call");
    await srv.sql("DROP FUNCTION test_vermerksperre()");
  }
}

test("anrufkosten: lässt sich ein Anruf mit unbestimmbaren Kosten nicht ablegen, meldet jeder Lauf den Speicher, bis es gelingt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = gemeinsam;
  const id = "call_ak_vermerk_gestoert";
  const speicherMeldung = "[anrufkosten] quelle=speicher grund=test:_Vermerk_gestoert call=call_ak_vermerk_gestoert";
  await gemeinsam.beendeterAnruf(id, { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S, to: NUMMER_OHNE_PREIS });
  await mitVermerksperre(srv, id, async () => {
    for (let lauf = 0; lauf < 2; lauf += 1) await einLaufMitAllenMeldungen(gemeinsam, t);
    assert.deepEqual(meldungstexte(srv, id), [speicherMeldung, speicherMeldung], "beide Läufe versuchen das Ablegen und melden den Speicher");
  });

  for (let lauf = 0; lauf < 2; lauf += 1) await einLaufMitAllenMeldungen(gemeinsam, t);
  assert.deepEqual(
    meldungstexte(srv, id),
    [speicherMeldung, speicherMeldung, "[anrufkosten] quelle=telnyx grund=kein_minutenpreis call=call_ak_vermerk_gestoert"],
    "ohne Störung wird der Anruf einmal mit seinem Grund gemeldet und dann nicht mehr",
  );
});

test("anrufkosten: nach mehr als 72 Stunden keine Zeile und kein Abruf, nach 6 Stunden erstmals gesehen genügt ein Abruf, mit vorhandener Zeile folgt keiner", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  const endeVorSekunden = {
    call_ak_alt_ohne_zeile: DREIUNDSIEBZIG_STUNDEN_S,
    call_ak_mit_zeile: SIEBEN_STUNDEN_S,
    call_ak_spaet_gesehen: SECHS_STUNDEN_S,
  };
  for (const [id, sekunden] of Object.entries(endeVorSekunden)) {
    attrappe.antworte(gespraechVon(id), gespraech(ERSTER_BETRAG_USD));
    await gemeinsam.beendeterAnruf(id, { endeVorSekunden: sekunden });
  }
  await srv.sql(
    "INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd) VALUES ($1, $2, $3, 2, $4)",
    ["call_ak_mit_zeile", BOOTSTRAP_TENANT_ID, ERSTER_BETRAG_MIKRO_USD, MOBIL_ZWEI_MINUTEN_MIKRO_USD],
  );

  assert.deepEqual((await gemeinsam.einLauf(t)).call_ak_spaet_gesehen, KOSTENZEILE_61_S);
  const danach = await gemeinsam.einLauf(t);
  assert.equal(attrappe.abrufe("conv_ak_spaet_gesehen"), 1, "nach 6 Stunden erstmals gesehen genügt ein Abruf");
  assert.equal(attrappe.abrufe("conv_ak_alt_ohne_zeile"), 0, "Ende vor mehr als 72 Stunden: kein Abruf");
  assert.equal(attrappe.abrufe("conv_ak_mit_zeile"), 0, "hat der Anruf schon eine Kostenzeile, fragt der Lauf ElevenLabs auch nach 7 Stunden nicht ab");
  assert.equal(danach.call_ak_alt_ohne_zeile, undefined, "Ende vor mehr als 72 Stunden: keine Zeile");
});

test("gespräch löschen: ist das Löschen bei ElevenLabs eingestellt, steht zuerst die Kostenzeile, dann löscht Hermes das Gespräch dort genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  attrappe.antworte("conv_gl_loeschen", mitLoeschfeld(true));
  const betragFreigeben = attrappe.halte("conv_gl_loeschen");
  t.after(betragFreigeben);
  await gemeinsam.beendeterAnruf("call_gl_loeschen", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
  const zeuge = await gemeinsam.beginneLauf();
  await gemeinsam.warteAufElevenLabs(t, () => attrappe.wartende("conv_gl_loeschen") === 1);
  betragFreigeben();
  const loeschenFreigeben = attrappe.halte("conv_gl_loeschen");

  await gemeinsam.warteAufElevenLabs(t, () => attrappe.wartende("conv_gl_loeschen") === 1);
  assert.equal(attrappe.abrufe("conv_gl_loeschen"), 1, "die zweite Anfrage zum Gespräch ist das DELETE, kein weiterer Abruf");
  assert.deepEqual((await zeilen(srv)).call_gl_loeschen, KOSTENZEILE_61_S, "die Kostenzeile steht, bevor ElevenLabs das Löschen beantwortet");

  loeschenFreigeben();
  await gemeinsam.bisAlleFaelligenDurchSind(t, zeuge);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_loeschen"), [200], "das Gespräch wird genau einmal gelöscht");
  assert.equal(attrappe.abrufe("conv_gl_loeschen"), 1, "nach dem Löschen fragt kein Lauf das Gespräch noch einmal ab");
  assert.deepEqual(kostenMeldungen(srv, "call_gl_loeschen"), [], "gelingt alles, meldet der Lauf nichts");
});

test("gespräch löschen: nur bei genau true am Gespräch wird gelöscht; bei false, fehlendem oder anderem Wert bleibt es bei ElevenLabs liegen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = gemeinsam;
  const bleibtLiegen = {
    call_gl_false: mitLoeschfeld(false),
    call_gl_feld_fehlt: mitLoeschfeld(undefined),
    call_gl_einstellungen_fehlen: gespraech(ERSTER_BETRAG_USD),
    call_gl_einstellungen_null: gespraechMitMetadaten({ cost_fiat: ERSTER_BETRAG_USD, call_duration_secs: GESPRAECH_61_S, deletion_settings: null }),
    call_gl_text: mitLoeschfeld("true"),
    call_gl_zahl: mitLoeschfeld(1),
  };
  const antworten = { ...bleibtLiegen, call_gl_true: mitLoeschfeld(true) };
  for (const [id, vorgabe] of Object.entries(antworten)) {
    attrappe.antworte(gespraechVon(id), vorgabe);
    await gemeinsam.beendeterAnruf(id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
  }

  await gemeinsam.einLauf(t);
  const stand = await gemeinsam.einLauf(t);
  for (const id of Object.keys(antworten)) assert.deepEqual(stand[id], KOSTENZEILE_61_S, `${id}: die Kosten stehen unabhängig vom Löschen`);
  assert.deepEqual(attrappe.loeschungen("conv_gl_true"), [200], "steht delete_transcript_and_pii am Gespräch genau auf true, wird es gelöscht");
  for (const id of Object.keys(bleibtLiegen))
    assert.deepEqual(attrappe.loeschungen(gespraechVon(id)), [], `${id}: ohne genau true bleibt das Gespräch bei ElevenLabs liegen`);
});

test("gespräch löschen: scheitert das Löschen, meldet es der Lauf und der nächste löscht erneut, ohne den Betrag neu zu lesen; nach Erfolg ist Ruhe", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = gemeinsam;
  const scheitern = { call_gl_gestoert: STOERUNG, call_gl_ohne_antwort: VERBINDUNG_BRICHT_AB };
  const ids = Object.keys(scheitern);
  for (const id of ids) {
    attrappe.antworte(gespraechVon(id), mitLoeschfeld(true));
    attrappe.antworteAufLoeschen(gespraechVon(id), scheitern[id]);
    await gemeinsam.beendeterAnruf(id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
  }
  const gescheitert = (id) => scheitern[id].status ?? null;

  await gemeinsam.einLauf(t);
  for (const id of ids) assert.deepEqual(attrappe.loeschungen(gespraechVon(id)), [gescheitert(id)], `${id}: der erste Lauf versucht das Löschen einmal`);
  await gemeinsam.warteAufMeldung(t, "call_gl_gestoert", /\[anrufkosten\] quelle=elevenlabs grund=\S*500\S* call=/);
  await gemeinsam.warteAufMeldung(t, "call_gl_ohne_antwort", /\[anrufkosten\] quelle=elevenlabs grund=\S*ohne_antwort call=/);

  for (const id of ids) attrappe.antworte(gespraechVon(id), mitLoeschfeld(true, { betrag: HOEHERER_BETRAG_USD }));
  await gemeinsam.einLauf(t);
  for (const id of ids)
    assert.deepEqual(attrappe.loeschungen(gespraechVon(id)), [gescheitert(id), gescheitert(id)], `${id}: der nächste Lauf versucht das Löschen erneut`);

  for (const id of ids) attrappe.antworteAufLoeschen(gespraechVon(id), GELOESCHT);
  await gemeinsam.einLauf(t);
  const stand = await gemeinsam.einLauf(t);
  for (const id of ids) {
    assert.deepEqual(attrappe.loeschungen(gespraechVon(id)), [gescheitert(id), gescheitert(id), 200], `${id}: nach dem gelungenen Löschen folgt kein weiteres`);
    assert.equal(attrappe.abrufe(gespraechVon(id)), 1, `${id}: für das Löschen wird das Gespräch nicht noch einmal gelesen`);
    assert.deepEqual(stand[id], KOSTENZEILE_61_S, `${id}: der gespeicherte Betrag bleibt gleich`);
  }
});

test("gespräch löschen: ist das Gespräch bei ElevenLabs schon weg (404), gilt es als gelöscht, ohne Wiederholung und ohne Fehlermeldung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  attrappe.antworte("conv_gl_schon_weg", mitLoeschfeld(true));
  attrappe.antworteAufLoeschen("conv_gl_schon_weg", SCHON_WEG);
  await gemeinsam.beendeterAnruf("call_gl_schon_weg", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });

  await gemeinsam.einLauf(t);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_schon_weg"), [404], "nach 404 folgt kein weiterer Löschversuch");
  assert.deepEqual(kostenMeldungen(srv, "call_gl_schon_weg"), [], "ein schon fehlendes Gespräch ist kein Fehler");
});

test("gespräch löschen: startet Hermes nach einem gescheiterten Löschen neu, löscht der nächste Lauf das Gespräch trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const dienst = await starteDienst();
  try {
    const { attrappe } = dienst;
    attrappe.antworte("conv_gl_neustart", mitLoeschfeld(true));
    attrappe.antworteAufLoeschen("conv_gl_neustart", STOERUNG);
    await dienst.beendeterAnruf("call_gl_neustart", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
    await dienst.einLauf(t);
    assert.deepEqual(attrappe.loeschungen("conv_gl_neustart"), [500], "Voraussetzung: vor dem Neustart ist das Löschen gescheitert");

    await dienst.neuStarten();
    attrappe.antworteAufLoeschen("conv_gl_neustart", GELOESCHT);
    const stand = await dienst.einLauf(t);
    assert.deepEqual(attrappe.loeschungen("conv_gl_neustart"), [500, 200], "nach dem Neustart wird das Gespräch gelöscht");
    assert.equal(attrappe.abrufe("conv_gl_neustart"), 1, "der Betrag wird auch nach dem Neustart nicht neu gelesen");
    assert.deepEqual(stand.call_gl_neustart, KOSTENZEILE_61_S);
  } finally {
    await dienst.beenden();
  }
});

test("gespräch löschen: ohne gespeicherte Kosten bleibt das Gespräch bei ElevenLabs, ob Betrag unbrauchbar, Speichern gescheitert oder Gespräch nicht fertig", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  const ohneKosten = {
    call_gl_betrag_fehlt: mitLoeschfeld(true, { betrag: null }),
    call_gl_nicht_speicherbar: mitLoeschfeld(true),
    call_gl_in_arbeit: mitLoeschfeld(true, { status: "processing" }),
  };
  await mitSpeichersperre(srv, "call_gl_nicht_speicherbar", async () => {
    for (const [id, vorgabe] of Object.entries({ ...ohneKosten, call_gl_mit_kosten: mitLoeschfeld(true) })) {
      attrappe.antworte(gespraechVon(id), vorgabe);
      await gemeinsam.beendeterAnruf(id, { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
    }

    await gemeinsam.einLauf(t);
    const stand = await gemeinsam.einLauf(t);
    assert.deepEqual(stand.call_gl_mit_kosten, KOSTENZEILE_61_S, "Voraussetzung: der Vergleichsanruf hat gespeicherte Kosten");
    assert.deepEqual(attrappe.loeschungen("conv_gl_mit_kosten"), [200], "mit gespeicherten Kosten wird das Gespräch gelöscht");
    for (const id of Object.keys(ohneKosten)) {
      assert.equal(stand[id], undefined, `Voraussetzung: ${id} hat keine gespeicherten Kosten`);
      assert.deepEqual(attrappe.loeschungen(gespraechVon(id)), [], `${id}: ohne gespeicherte Kosten bleibt das Gespräch bei ElevenLabs`);
    }
  });
});

test("gespräch löschen: scheitert das Löschen dauerhaft, versucht es Hermes ab 72 Stunden nach Anrufende nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = gemeinsam;
  attrappe.antworte("conv_gl_dauerhaft", mitLoeschfeld(true));
  attrappe.antworteAufLoeschen("conv_gl_dauerhaft", STOERUNG);
  await gemeinsam.beendeterAnruf("call_gl_dauerhaft", { endeVorSekunden: ZWEIEINHALB_MINUTEN_NACH_ENDE_S });
  await gemeinsam.einLauf(t);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_dauerhaft"), [500, 500], "innerhalb der 72 Stunden versucht es jeder Lauf erneut");

  await gemeinsam.uhrVorstellen(DREIUNDSIEBZIG_STUNDEN_S * MS_JE_SEKUNDE);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_dauerhaft"), [500, 500], "73 Stunden nach Anrufende folgt kein Löschversuch mehr");
});
