import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { beginneMinutenlauf, bisMinutenlaufFertig } from "../anrufe/minutenlauf-zeuge.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { GELOESCHT, gespraech, starteElAttrappe } from "./elevenlabs-gespraeche-attrappe.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const UEBERLAPPENDE_TAKTE = 5;
const TESTBEGINN_MS = Date.parse("2026-03-02T10:00:00.000Z");
const ZWEITER_KUNDE = "t_zweiter_kunde";
const MS_JE_MINUTE = 60_000;
const MS_JE_SEKUNDE = 1000;

const EINE_MINUTE_NACH_ENDE_S = 61;
const ZWEI_MINUTEN_NACH_ENDE_S = 120;
const ZWEIEINHALB_MINUTEN_NACH_ENDE_S = 150;
const DREI_MINUTEN_NACH_ENDE_S = 180;
const DREIUNDSIEBZIG_STUNDEN_S = 73 * 3600;
const GESPRAECH_61_S = 61;

const BETRAG_MIKRO_USD = 120_000;

const ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    answered_at, ended_at, billed_at, max_duration_s, provider, elevenlabs_conversation_id)
  VALUES ($1, $2, 'tok_' || $1, 'outbound', 'completed', '+15005550006', '+4915112345678', 'Termin vereinbaren', $3, $3, $4, $4, 600, 'telnyx', $5)`;
const BETRAG_ANLEGEN = "INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_loeschen_offen) VALUES ($1, $2, $3, $4)";
const BETRAEGE_LESEN = "SELECT call_id, elevenlabs_mikro_usd::float8 AS mikro_usd FROM anruf_kosten WHERE call_id NOT LIKE 'call_zeuge_%'";

const gespraechVon = (callId) => callId.replace("call_", "conv_");
const STOERUNG = Object.freeze({ status: 500, koerper: { detail: "intern" } });
const SCHON_WEG = Object.freeze({ status: 404, koerper: { detail: "not found" } });
const VERBINDUNG_BRICHT_AB = Object.freeze({ abbruch: true });

async function legeBeendetenAnrufAn(srv, jetztMs, { id, tenantId = BOOTSTRAP_TENANT_ID, endeVorSekunden = ZWEIEINHALB_MINUTEN_NACH_ENDE_S }) {
  const endeMs = jetztMs - endeVorSekunden * MS_JE_SEKUNDE;
  const annahme = new Date(endeMs - GESPRAECH_61_S * MS_JE_SEKUNDE).toISOString();
  await srv.sql(ANRUF_ANLEGEN, [id, tenantId, annahme, new Date(endeMs).toISOString(), gespraechVon(id)]);
}

async function starteDienst() {
  const attrappe = await starteElAttrappe();
  let srv;
  let jetztMs = TESTBEGINN_MS;
  const uhrStellen = () => srv.uhr.stellen(new Date(jetztMs).toISOString());
  const anrufMitBetrag = async (id, { loeschenOffen, tenantId = BOOTSTRAP_TENANT_ID, ...angaben }) => {
    await legeBeendetenAnrufAn(srv, jetztMs, { id, tenantId, ...angaben });
    await srv.sql(BETRAG_ANLEGEN, [id, tenantId, BETRAG_MIKRO_USD, loeschenOffen]);
  };
  const beginneLauf = () => beginneMinutenlauf(srv, { beendetUm: new Date(jetztMs - ZWEI_MINUTEN_NACH_ENDE_S * MS_JE_SEKUNDE).toISOString() });
  const beenden = async () => {
    await srv?.stop();
    await attrappe.close();
  };
  try {
    srv = await starteHermesAufTestdatenbank({ env: { ELEVENLABS_API_BASE: attrappe.url, ...MINUTENTAKT_AUF_SIGNAL } });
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
    anrufOhneBetrag: (id, angaben) => legeBeendetenAnrufAn(srv, jetztMs, { id, ...angaben }),
    zuLoeschen: (id, angaben) => anrufMitBetrag(id, { ...angaben, loeschenOffen: true }),
    nichtZuLoeschen: (id, angaben) => anrufMitBetrag(id, { ...angaben, loeschenOffen: false }),
    beginneLauf,
    beenden,
    einLauf: async (t) => bisMinutenlaufFertig(t, srv, await beginneLauf()),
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

async function betraege(srv) {
  const { rows } = await srv.sql(BETRAEGE_LESEN);
  return Object.fromEntries(rows.map(({ call_id: callId, mikro_usd: mikroUsd }) => [callId, mikroUsd]));
}

const kostenMeldungen = (srv, callId) =>
  srv.stdout.split("\n").filter((logZeile) => logZeile.includes("[anrufkosten] quelle=") && logZeile.endsWith(` call=${callId}`));

test("minutenlauf: fehlt zu einem Gespräch der Betrag, fragt kein Lauf ElevenLabs danach und keiner löscht es dort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  attrappe.antworte("conv_ml_ohne_betrag", gespraech(0.12));
  await gemeinsam.anrufOhneBetrag("call_ml_ohne_betrag");

  await gemeinsam.einLauf(t);
  await gemeinsam.einLauf(t);

  assert.deepEqual(
    { abrufe: attrappe.abrufe("conv_ml_ohne_betrag"), loeschungen: attrappe.loeschungen("conv_ml_ohne_betrag"), betrag: (await betraege(srv)).call_ml_ohne_betrag },
    { abrufe: 0, loeschungen: [], betrag: undefined },
  );
});

test("gespräch löschen: ein vorgemerktes Gespräch löscht Hermes ab 2 Minuten nach dem Ende genau einmal bei ElevenLabs, ohne es zu lesen; der Betrag bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  await gemeinsam.zuLoeschen("call_gl_vorgemerkt", { endeVorSekunden: EINE_MINUTE_NACH_ENDE_S });
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_vorgemerkt"), [], "eine Minute nach dem Ende bleibt das Gespräch noch liegen");

  await gemeinsam.uhrVorstellen(MS_JE_MINUTE);
  await gemeinsam.einLauf(t);
  await gemeinsam.einLauf(t);

  assert.deepEqual(attrappe.loeschungen("conv_gl_vorgemerkt"), [200]);
  assert.equal(attrappe.abrufe("conv_gl_vorgemerkt"), 0);
  assert.equal((await betraege(srv)).call_gl_vorgemerkt, 120_000);
  assert.deepEqual(kostenMeldungen(srv, "call_gl_vorgemerkt"), [], "gelingt alles, meldet der Lauf nichts");
});

test("gespräch löschen: ist ein Gespräch nicht zum Löschen vorgemerkt, bleibt es bei ElevenLabs liegen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await gemeinsam.nichtZuLoeschen("call_gl_bleibt");

  await gemeinsam.einLauf(t);

  assert.deepEqual(gemeinsam.attrappe.loeschungen("conv_gl_bleibt"), []);
});

test("gespräch löschen: antwortet ElevenLabs langsam, löscht kein überlappender Lauf dasselbe Gespräch ein zweites Mal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  const freigeben = attrappe.halte("conv_gl_ueberlapp");
  t.after(freigeben);
  await gemeinsam.zuLoeschen("call_gl_ueberlapp");

  const zeuge = await gemeinsam.beginneLauf();
  await gemeinsam.warteAufElevenLabs(t, () => attrappe.wartende("conv_gl_ueberlapp") >= 1);
  for (let takt = 0; takt < UEBERLAPPENDE_TAKTE; takt += 1) {
    starteMinutenlauf(srv);
    assert.equal((await abrufMitFrist(`${srv.localUrl}/api/calls/call_gl_ueberlapp`)).status, HTTP_OK);
  }
  assert.equal(attrappe.wartende("conv_gl_ueberlapp"), 1, "solange ElevenLabs noch antwortet, löscht kein weiterer Lauf dasselbe Gespräch");

  freigeben();
  await bisMinutenlaufFertig(t, srv, zeuge);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_ueberlapp"), [200], "auch danach folgt kein zweites Löschen");
});

test("gespräch löschen: haben zwei Kunden je ein vorgemerktes Gespräch, werden beide gelöscht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  await srv.sql("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [ZWEITER_KUNDE]);
  await gemeinsam.zuLoeschen("call_zk_erster");
  await gemeinsam.zuLoeschen("call_zk_zweiter", { tenantId: ZWEITER_KUNDE });

  await gemeinsam.beginneLauf();
  await gemeinsam.warteAufElevenLabs(t, () => attrappe.loeschungen("conv_zk_erster").length > 0 && attrappe.loeschungen("conv_zk_zweiter").length > 0);

  assert.deepEqual([attrappe.loeschungen("conv_zk_erster"), attrappe.loeschungen("conv_zk_zweiter")], [[200], [200]]);
});

test("gespräch löschen: lässt sich eine Löschung nicht vermerken, wird es gemeldet, der nächste Anruf kommt trotzdem dran, und danach gelingt auch der Vermerk", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  await gemeinsam.zuLoeschen("call_gl_gesperrt", { endeVorSekunden: DREI_MINUTEN_NACH_ENDE_S });
  await gemeinsam.zuLoeschen("call_gl_danach");
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "anruf_kosten", bei: "UPDATE", wenn: "NEW.call_id = 'call_gl_gesperrt'" });

  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_danach"), [200]);
  await gemeinsam.warteAufMeldung(t, "call_gl_gesperrt", /\[anrufkosten\] quelle=speicher grund=\S+ call=/);

  await stoerung.beheben();
  attrappe.antworteAufLoeschen("conv_gl_gesperrt", SCHON_WEG);
  await gemeinsam.einLauf(t);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_gesperrt"), [200, 404], "nach dem gelungenen Vermerk folgt kein weiterer Versuch");
});

test("gespräch löschen: scheitert das Löschen, meldet es der Lauf und der nächste löscht erneut, ohne das Gespräch zu lesen; nach Erfolg ist Ruhe", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  attrappe.antworteAufLoeschen("conv_gl_gestoert", STOERUNG);
  attrappe.antworteAufLoeschen("conv_gl_ohne_antwort", VERBINDUNG_BRICHT_AB);
  for (const id of ["call_gl_gestoert", "call_gl_ohne_antwort"]) await gemeinsam.zuLoeschen(id);

  await gemeinsam.einLauf(t);
  await gemeinsam.warteAufMeldung(t, "call_gl_gestoert", /\[anrufkosten\] quelle=\S+ grund=loeschen_gescheitert:500 call=/);
  await gemeinsam.warteAufMeldung(t, "call_gl_ohne_antwort", /\[anrufkosten\] quelle=\S+ grund=loeschen_gescheitert:ohne_antwort call=/);
  await gemeinsam.einLauf(t);
  assert.deepEqual([attrappe.loeschungen("conv_gl_gestoert"), attrappe.loeschungen("conv_gl_ohne_antwort")], [[500, 500], [null, null]], "jeder Lauf versucht es einmal");

  for (const gespraechId of ["conv_gl_gestoert", "conv_gl_ohne_antwort"]) attrappe.antworteAufLoeschen(gespraechId, GELOESCHT);
  await gemeinsam.einLauf(t);
  await gemeinsam.einLauf(t);
  assert.deepEqual([attrappe.loeschungen("conv_gl_gestoert"), attrappe.loeschungen("conv_gl_ohne_antwort")], [[500, 500, 200], [null, null, 200]], "nach dem gelungenen Löschen folgt kein weiteres");
  assert.deepEqual([attrappe.abrufe("conv_gl_gestoert"), attrappe.abrufe("conv_gl_ohne_antwort")], [0, 0], "für das Löschen liest Hermes das Gespräch nicht");
  const { call_gl_gestoert: gestoert, call_gl_ohne_antwort: ohneAntwort } = await betraege(srv);
  assert.deepEqual([gestoert, ohneAntwort], [120_000, 120_000], "der gespeicherte Betrag bleibt gleich");
  const logZeilen = srv.stdout.split("\n").filter((logZeile) => logZeile.includes("[anrufkosten]"));
  assert.deepEqual(logZeilen.filter((logZeile) => /\+\d{6,}/.test(logZeile)), [], "in den Meldungen steht keine Telefonnummer");
});

test("gespräch löschen: ist das Gespräch bei ElevenLabs schon weg (404), gilt es als gelöscht, ohne Wiederholung und ohne Fehlermeldung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, attrappe } = gemeinsam;
  attrappe.antworteAufLoeschen("conv_gl_schon_weg", SCHON_WEG);
  await gemeinsam.zuLoeschen("call_gl_schon_weg");

  await gemeinsam.einLauf(t);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_schon_weg"), [404], "nach 404 folgt kein weiterer Löschversuch");
  assert.deepEqual(kostenMeldungen(srv, "call_gl_schon_weg"), [], "ein schon fehlendes Gespräch ist kein Fehler");
});

test("gespräch löschen: startet Hermes nach einem gescheiterten Löschen neu, löscht der nächste Lauf das Gespräch trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = gemeinsam;
  attrappe.antworteAufLoeschen("conv_gl_neustart", STOERUNG);
  await gemeinsam.zuLoeschen("call_gl_neustart");
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_neustart"), [500], "Voraussetzung: vor dem Neustart ist das Löschen gescheitert");

  await gemeinsam.neuStarten();
  attrappe.antworteAufLoeschen("conv_gl_neustart", GELOESCHT);
  await gemeinsam.einLauf(t);

  assert.deepEqual(attrappe.loeschungen("conv_gl_neustart"), [500, 200]);
});

test("gespräch löschen: scheitert das Löschen dauerhaft, versucht es Hermes ab 72 Stunden nach Anrufende nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = gemeinsam;
  attrappe.antworteAufLoeschen("conv_gl_dauerhaft", STOERUNG);
  await gemeinsam.zuLoeschen("call_gl_dauerhaft");
  await gemeinsam.einLauf(t);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_dauerhaft"), [500, 500], "innerhalb der 72 Stunden versucht es jeder Lauf erneut");

  await gemeinsam.uhrVorstellen(DREIUNDSIEBZIG_STUNDEN_S * MS_JE_SEKUNDE);
  await gemeinsam.einLauf(t);
  assert.deepEqual(attrappe.loeschungen("conv_gl_dauerhaft"), [500, 500], "73 Stunden nach Anrufende folgt kein Löschversuch mehr");
});
