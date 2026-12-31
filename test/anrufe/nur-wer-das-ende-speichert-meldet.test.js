import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { andereInstanzSchreibtZuerst, andereInstanzSpeichertEnde, liestNur, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { GESCHEITERT, LAEUFT_NOCH, folgenVon, meldeLeitungAufgelegt, meldeRueckfall, stelleZuUndBei503Erneut, werkzeug } from "./gespraech-nach-auflegen.js";
import { VORSPANN_ZUSTAND_SQL, calleeVon, elVon } from "./leitung-nachfrage-attrappe.js";
import { eingehend, endeVon, endstatus, starteWelt, verbunden, warte } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_KONFLIKT = 409;
const ENDE_VOR_MS = 20_000;
const ANDERES_ENDE = Object.freeze({ status: "failed", grund: "busy" });
const ZIEL = "+4915112392777";
const AUFTRAG = "Termin am Donnerstag vereinbaren";

const NICHT_VERBUNDEN_SQL = "UPDATE call SET bridged_at = NULL WHERE id = $1";
const KLINGELT_NOCH_SQL = "UPDATE call SET answered_at = NULL, bridged_at = NULL WHERE id = $1";
const OHNE_GESPRAECH_SQL = "UPDATE call SET elevenlabs_conversation_id = NULL WHERE id = $1";
const OHNE_SPRACHAGENT_SQL = "UPDATE call SET cost_profile = NULL WHERE id = $1";
const ZEILEN_LOESCHEN_SQL = "DELETE FROM transcript_segment WHERE call_id = $1";
const PLAETZE_FREIGEBEN_SQL = "DELETE FROM leitungsplatz";
const ANRUF_AN_SQL = "SELECT id FROM call WHERE to_e164 = $1";
const MANDANT_SQL = "SELECT tenant_id FROM call WHERE id = $1";

const UEBERGABE_GESCHEITERT = "el_uebergabe_gescheitert";

const isoZeit = (ms) => new Date(ms).toISOString();

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

async function nichtVerbunden(callId) {
  await verbunden(welt, callId);
  await welt.srv.sql(NICHT_VERBUNDEN_SQL, [callId]);
  await welt.srv.sql(OHNE_GESPRAECH_SQL, [callId]);
  return callId;
}

async function mitVorspann(callId) {
  await nichtVerbunden(callId);
  const { rows: [{ tenant_id: mandant }] } = await welt.srv.sql(MANDANT_SQL, [callId]);
  await welt.srv.sql(VORSPANN_ZUSTAND_SQL, [callId, mandant]);
  return callId;
}

async function eingehendOhneGespraech(callId) {
  await eingehend(welt, callId, { mitGespraech: false });
  await welt.srv.sql(OHNE_SPRACHAGENT_SQL, [callId]);
  await welt.srv.sql(ZEILEN_LOESCHEN_SQL, [callId]);
  return callId;
}

const meldeAufgelegt = (callId, leitungVon) =>
  meldeLeitungAufgelegt(welt.srv, { callId, leitung: leitungVon(callId), signer: welt.signer, jetztMs: welt.jetztMs });

const legtAuf = (leitungVon) => async (callId) => assert.equal(await meldeAufgelegt(callId, leitungVon), HTTP_OK);

const brichAb = (callId) => werkzeug(welt.srv, "cancel_call", { call_id: callId });

async function meldungenZu(callId) {
  const { meldungen } = await folgenVon(welt.srv.sql, callId);
  return meldungen;
}

const abgeschlossen = (t, callId) =>
  warte(t, welt, { worauf: `das Ende von ${callId} ist dem Kunden gemeldet`, bis: async () => {
    const meldungen = await meldungenZu(callId);
    return meldungen.length > 0;
  } });

async function weitererAnrufGemeldet(t, callId) {
  const zeuge = await nichtVerbunden(`${callId}_danach`);
  await legtAuf(calleeVon)(zeuge);
  await abgeschlossen(t, zeuge);
}

const AUSLOESER = [
  { fall: "meldet Telnyx, dass der Angerufene aufgelegt hat", id: "call_verloren_callee", anlegen: mitVorspann, loeseAus: legtAuf(calleeVon) },
  { fall: "meldet Telnyx, dass ElevenLabs vor der Verbindung aufgelegt hat", id: "call_verloren_el", anlegen: mitVorspann, loeseAus: legtAuf(elVon) },
  { fall: "meldet Telnyx das Auflegen eines Anrufs, dessen Vorspann-Zustand fehlt", id: "call_verloren_ohne_zustand", anlegen: nichtVerbunden, loeseAus: legtAuf(calleeVon) },
  { fall: "bricht der Kunde den Anruf ab", id: "call_verloren_abbruch", anlegen: nichtVerbunden, loeseAus: brichAb },
  {
    fall: "meldet Telnyx das Ende eines eingehenden Anrufs ohne Gespräch",
    id: "call_verloren_eingehend",
    anlegen: eingehendOhneGespraech,
    loeseAus: async (callId) => assert.equal(await endstatus(welt, callId, { status: "failed" }), HTTP_OK),
  },
  {
    fall: "meldet ElevenLabs das Gespräch als gescheitert",
    id: "call_verloren_abfrage",
    anlegen: async (callId) => {
      await verbunden(welt, callId);
      await welt.srv.sql(KLINGELT_NOCH_SQL, [callId]);
      welt.anbieter.gespraechIst(callId, GESCHEITERT);
    },
    loeseAus: (callId) => setzeFrist(welt.srv.sql, { callId, art: "abfrage", um: isoZeit(welt.jetztMs) }),
  },
  {
    fall: "läuft die Höchstdauer ab",
    id: "call_verloren_hoechstdauer",
    anlegen: nichtVerbunden,
    loeseAus: async (callId) => {
      await welt.srv.sql("UPDATE call SET max_duration_s = 1 WHERE id = $1", [callId]);
      await setzeFrist(welt.srv.sql, { callId, art: "hoechstdauer", um: isoZeit(welt.jetztMs) });
    },
  },
];

const wartetAufEnde = (t, callId) =>
  warte(t, welt, { worauf: `${callId} ist beendet`, bis: async () => (await endeVon(welt, callId)).status !== "active" });

async function erwarteNurDasAndereEnde(t, callId, endeUm) {
  await wartetAufEnde(t, callId);
  await weitererAnrufGemeldet(t, callId);
  await welt.srv.hintergrund.abwarten();
  const { status, grund, ende } = await endeVon(welt, callId);
  assert.deepEqual({ status, grund, ende }, { ...ANDERES_ENDE, ende: endeUm }, "es gilt das Ende, das die andere Instanz gespeichert hat");
  assert.deepEqual(await meldungenZu(callId), [], "die Meldung schickt die Instanz, die das Ende gespeichert hat; eine zweite von hier wäre doppelt");
}

for (const { fall, id, anlegen, loeseAus } of AUSLOESER)
  test(`${fall}, während eine andere Instanz das Ende schon speichert, bekommt der Kunde von dieser Instanz keine zweite Meldung`, GRENZE, async (t) => {
    await anlegen(id);
    const endeUm = isoZeit(welt.jetztMs - ENDE_VOR_MS);
    await andereInstanzSchreibtZuerst(t, welt.srv.sql, andereInstanzSpeichertEnde(id, { ...ANDERES_ENDE, endeUm }));
    await loeseAus(id);
    await erwarteNurDasAndereEnde(t, id, endeUm);
  });

test("kommt der Anruf nicht bis zur Wahl, während eine andere Instanz ihn schon beendet, bekommt der Kunde von dieser Instanz keine zweite Meldung", GRENZE, async (t) => {
  await welt.srv.sql(PLAETZE_FREIGEBEN_SQL);
  const vorspann = Promise.withResolvers();
  welt.anbieter.vorspannIst(() => vorspann.promise);
  const antwort = abrufMitFrist(`${welt.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
  });
  try {
    const { id } = await warte(t, welt, { worauf: "der neue Anruf ist angelegt", bis: async () => {
      const { rows } = await welt.srv.sql(ANRUF_AN_SQL, [ZIEL]);
      return rows[0];
    } });
    const endeUm = isoZeit(welt.jetztMs);
    await andereInstanzSchreibtZuerst(t, welt.srv.sql, andereInstanzSpeichertEnde(id, { ...ANDERES_ENDE, endeUm }));
    vorspann.resolve({ status: 500, rumpf: { detail: "gestört" } });
    assert.equal((await antwort).status, HTTP_KONFLIKT);
    await erwarteNurDasAndereEnde(t, id, endeUm);
  } finally {
    vorspann.resolve({ status: 500, rumpf: {} });
    welt.anbieter.vorspannIst(null);
  }
});

test("legt ElevenLabs vor der Verbindung auf und hat eine andere Instanz das Ende schon gespeichert, legt Hermes die Leitung zum Angerufenen trotzdem auf", GRENZE, async (t) => {
  const id = await mitVorspann("call_verloren_leitung");
  await andereInstanzSchreibtZuerst(t, welt.srv.sql, andereInstanzSpeichertEnde(id, { ...ANDERES_ENDE, endeUm: isoZeit(welt.jetztMs) }));
  await legtAuf(elVon)(id);
  await warte(t, welt, { worauf: "Hermes legt die Leitung zum Angerufenen auf, statt ihn in der Stille hängen zu lassen", bis: () => welt.anbieter.aufgelegt(calleeVon(id)) > 0 });
});

const ZWEIMAL = [
  { fall: "meldet Telnyx beide Leitungen gleichzeitig als aufgelegt", id: "call_zweimal_leitungen", leitungen: [calleeVon, elVon] },
  { fall: "meldet Telnyx dieselbe Leitung zweimal gleichzeitig als aufgelegt", id: "call_zweimal_gleich", leitungen: [calleeVon, calleeVon] },
  { fall: "bricht der Kunde ab, während der Angerufene auflegt", id: "call_zweimal_abbruch", leitungen: [calleeVon], zugleich: brichAb },
];

const MIT_ODER_OHNE_VORSPANN = [
  { stand: "", anlegen: mitVorspann, endung: "" },
  { stand: " und fehlt der Vorspann-Zustand", anlegen: nichtVerbunden, endung: "_ohne_zustand" },
];

async function telnyxMeldetGleichzeitig(callId, { leitungen, zugleich }) {
  const antworten = await stelleZuUndBei503Erneut(leitungen.map((leitungVon) => () => meldeAufgelegt(callId, leitungVon)), () => zugleich?.(callId));
  assert.deepEqual(antworten, leitungen.map(() => HTTP_OK), `Hermes bestätigt jede Meldung spätestens bei der zweiten Zustellung mit 200, bekam: ${antworten}`);
}

async function erwarteEinmalAbgeschlossen(t, callId) {
  await abgeschlossen(t, callId);
  await weitererAnrufGemeldet(t, callId);
  await welt.srv.hintergrund.abwarten();
  const meldungen = await meldungenZu(callId);
  assert.equal(meldungen.length, 1, JSON.stringify(meldungen));
  assert.equal((await endeVon(welt, callId)).buchungen, 1);
}

for (const { fall, id, leitungen, zugleich } of ZWEIMAL)
  for (const { stand, anlegen, endung } of MIT_ODER_OHNE_VORSPANN)
    test(`${fall}${stand}, bekommt der Kunde genau eine Meldung und eine Buchung`, GRENZE, async (t) => {
      const callId = `${id}${endung}`;
      await anlegen(callId);
      await telnyxMeldetGleichzeitig(callId, { leitungen, zugleich });
      await erwarteEinmalAbgeschlossen(t, callId);
    });

test("melden beide Leitungen eines geführten Gesprächs nacheinander ihr Ende, bezahlt der Kunde seine Minute einmal, und es wird keine Schätzung in Cent gebucht", GRENZE, async (t) => {
  const id = await verbunden(welt, "call_bucht_nacheinander");
  await legtAuf(calleeVon)(id);
  await legtAuf(elVon)(id);
  await warte(t, welt, { worauf: `${id} ist gebucht`, bis: async () => (await endeVon(welt, id)).buchungen > 0 });
  await weitererAnrufGemeldet(t, id);
  await welt.srv.hintergrund.abwarten();
  const { status, minuten, buchungen } = await endeVon(welt, id);
  assert.deepEqual({ status, minuten, buchungen }, { status: "completed", minuten: 1, buchungen: 1 });
  const { usage } = await welt.srv.leseSpeicher();
  assert.equal(usage[BOOTSTRAP_TENANT_ID]?.costCents ?? 0, 0, "Schätzung in Cent");
});

test("bricht der Kunde ab, während Hermes bei ElevenLabs nachfragt, und meldet ElevenLabs danach einen Fehler, bekommt der Kunde nur die Meldung über seinen Abbruch", GRENZE, async (t) => {
  const id = "call_abbruch_bei_abfrage";
  await verbunden(welt, id);
  await welt.srv.sql(KLINGELT_NOCH_SQL, [id]);
  const elevenLabs = Promise.withResolvers();
  welt.anbieter.gespraechIst(id, () => elevenLabs.promise);
  try {
    await setzeFrist(welt.srv.sql, { callId: id, art: "abfrage", um: isoZeit(welt.jetztMs) });
    await warte(t, welt, { worauf: "Hermes fragt ElevenLabs nach dem Gespräch", bis: () => welt.anbieter.gefragt(id) > 0 });
    await brichAb(id);
  } finally {
    welt.anbieter.gespraechIst(id, LAEUFT_NOCH);
    elevenLabs.resolve(GESCHEITERT(id));
  }
  await abgeschlossen(t, id);
  await weitererAnrufGemeldet(t, id);
  await welt.srv.hintergrund.abwarten();
  const meldungen = await meldungenZu(id);
  assert.equal(meldungen.length, 1, JSON.stringify(meldungen));
  const { status, grund } = await endeVon(welt, id);
  assert.deepEqual({ status, grund }, { status: "cancelled", grund: null });
});

test("kommt die zweite Meldung über das Auflegen erst nach einem Neustart, bleibt es bei einer Meldung an den Kunden und einer Buchung", START, async (t) => {
  const ausgehend = await mitVorspann("call_neustart_ausgehend");
  const eingehender = await eingehendOhneGespraech("call_neustart_eingehend");
  await legtAuf(calleeVon)(ausgehend);
  assert.equal(await endstatus(welt, eingehender, { status: "failed" }), HTTP_OK);
  for (const id of [ausgehend, eingehender]) await abgeschlossen(t, id);
  const vorher = await Promise.all([ausgehend, eingehender].map((id) => endeVon(welt, id)));

  await welt.srv.hintergrund.abwarten();
  welt.srv = await welt.srv.neustart();
  await welt.vergehen(0);
  await legtAuf(elVon)(ausgehend);
  await legtAuf(calleeVon)(ausgehend);
  assert.equal(await endstatus(welt, eingehender, { status: "failed", nummer: 2 }), HTTP_OK);
  for (const id of [ausgehend, eingehender]) await erwarteEinmalAbgeschlossen(t, id);
  assert.deepEqual(await Promise.all([ausgehend, eingehender].map((id) => endeVon(welt, id))), vorher);
});

test("beendet Hermes einen Anruf, weil die Übergabe an ElevenLabs scheiterte, meldet und bucht es ihn sofort, ohne auf die Endmeldung von Telnyx zu warten, und danach nicht noch einmal", GRENZE, async (t) => {
  const id = await nichtVerbunden("call_rueckfall_schliesst_ab");
  assert.equal(await meldeRueckfall(welt.srv, { callId: id, signer: welt.signer, jetztMs: welt.jetztMs }), HTTP_OK);
  await abgeschlossen(t, id);
  const { status, grund } = await endeVon(welt, id);
  assert.deepEqual({ status, grund }, { status: "failed", grund: UEBERGABE_GESCHEITERT });
  assert.equal(await endstatus(welt, id), HTTP_OK);
  await erwarteEinmalAbgeschlossen(t, id);
});

test("kann Hermes einen Anruf gleich nach dem gespeicherten Ende einmal nicht lesen, bekommt der Kunde seine Meldung trotzdem, denn kein anderer Auslöser holt sie nach", GRENZE, async (t) => {
  const id = await nichtVerbunden("call_nach_ende_nicht_lesbar");
  const stoerung = await stoereDatenbank(t, welt.srv.sql, { tabelle: "call", bei: "lesen", wenn: `gelesen.id = '${id}' AND gelesen.status <> 'active' AND ${liestNur("call")}`, hoechstens: 1 });
  await legtAuf(calleeVon)(id);
  await warte(t, welt, { worauf: `das Lesen von ${id} nach dem Ende ist gescheitert`, bis: async () => (await stoerung.treffer()) > 0 });
  await erwarteEinmalAbgeschlossen(t, id);
});
