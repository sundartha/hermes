import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { wiederholeFristenBis } from "./fristen-wiederholen.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997488";
const ANDERES_ZIEL = "+4915112997489";
const AUFTRAG_FRIST_MS = 20_000;
const FUENF_MINUTEN_MS = 300_000;
const SCHNELL_WIEDERHOLEN = { FRISTEN_TAKT_MS: "20", AUFLEGEN_ERNEUT_MS: "10" };

async function starteAnrufAn(srv, ziel) {
  const { status, koerper } = await starteAnruf(srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

const meldungZu = ({ signer }, angaben) => leitungsmeldung(signer, { leitung: "leitung_1", von: EIGENE_NUMMER, an: ZIEL, ...angaben });
const melde = (hermes, angaben) => stelleMeldungZu(hermes.srv, meldungZu(hermes, angaben));

async function brichAb(srv, callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  await srv.hintergrund.abwarten();
  return antwort.json();
}

async function endeVon(srv, callId) {
  const [{ status, failure_reason: grund }] = (await srv.sql(ENDE_SQL, [callId])).rows;
  return { status, grund };
}

const befehleAn = (anbieter, leitung) => anbieter.aufgelegteLeitungen().filter((aufgelegt) => aufgelegt === leitung).length;
const bisBefehle = (t, { srv, anbieter }, { leitung, anzahl }) =>
  warteAuf(
    () => `Auflegebefehle für ${leitung}: ${befehleAn(anbieter, leitung)} von ${anzahl}`,
    (signal) => srv.warteBis({ signal }, () => befehleAn(anbieter, leitung) >= anzahl, [anbieter.ereignisse]),
    t.signal,
  );

test("Meldet Telnyx über die eigene Verbindung einen Anruf, den Hermes nicht kennt, legt Hermes ihn auf", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });

  assert.equal(await melde(hermes, { typ: "call.initiated" }), 200);

  assert.deepEqual(hermes.anbieter.aufgelegteLeitungen(), ["leitung_1"]);
});

test("Scheitert das Auflegen eines unbekannten Anrufs, antwortet Hermes 503, und wenn Telnyx dieselbe Meldung wiederholt, legt Hermes erneut auf", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, WEBHOOK_ZUSTELLUNG_SECRET }, auflegeantworten: [500] });
  const meldung = meldungZu(hermes, { typ: "call.answered" });

  assert.equal(await stelleMeldungZu(hermes.srv, meldung), 503, "das Auflegen ist gescheitert");
  assert.equal(await stelleMeldungZu(hermes.srv, meldung), 200, "das Auflegen ist gelungen");

  assert.deepEqual(hermes.anbieter.aufgelegteLeitungen(), ["leitung_1", "leitung_1"]);
});

test("Kommt ein unbekannter Anruf über eine fremde Verbindung, etwa ein eingehender, legt Hermes ihn nicht auf", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });

  assert.equal(await melde(hermes, { typ: "call.initiated", verbindung: "fremde_verbindung", von: ZIEL, an: EIGENE_NUMMER }), 200);

  assert.deepEqual(hermes.anbieter.aufgelegteLeitungen(), []);
});

test("Wählt ein Server neue Anrufe auf der heutigen Methode, legt er einen unbekannten Anruf nicht auf", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, OUTBOUND_WEG: "telnyx_vorspann" } });

  assert.equal(await melde(hermes, { typ: "call.initiated" }), 200);

  assert.deepEqual(hermes.anbieter.aufgelegteLeitungen(), []);
});

test("Wählt ein Server neue Anrufe auf der heutigen Methode, legt er einen abgebrochenen Anruf auf, den ElevenLabs vorher noch gewählt hat", ZEITGRENZE, async (t) => {
  const { srv: neuerWeg, signer, anbieter } = await starteHermes(t, { env: NEUER_WEG });
  await brichAb(neuerWeg, await starteAnrufAn(neuerWeg, ZIEL));
  const srv = await neuerWeg.neustart({ env: { OUTBOUND_WEG: "telnyx_vorspann" } });
  t.after(() => srv.stop());

  assert.equal(await melde({ srv, signer }, { typ: "call.initiated" }), 200);

  assert.deepEqual(anbieter.aufgelegteLeitungen(), ["leitung_1"]);
});

test("Antwortet ElevenLabs nicht rechtzeitig auf den Auftrag und wählt trotzdem, legt Hermes auf, und der Anruf bleibt mit unklarem Start beendet", ZEITGRENZE, async (t) => {
  const tor = Promise.withResolvers();
  t.after(() => tor.resolve());
  const hermes = await starteHermes(t, { env: NEUER_WEG, startantwort: () => tor.promise });
  const { srv, anbieter } = hermes;
  await uhrAnhalten(srv);
  const start = starteAnruf(srv, ZIEL);
  await srv.warteBis(t, () => anbieter.elevenLabsAuftraege().length === 1, [anbieter.ereignisse]);
  await uhrVorstellen(srv, AUFTRAG_FRIST_MS);
  await start;
  const { id, startedAt } = (await srv.leseSpeicher()).calls.find(({ to }) => to === ZIEL);

  assert.equal(await melde(hermes, { typ: "call.initiated", um: startedAt }), 200);

  assert.deepEqual(anbieter.aufgelegteLeitungen(), ["leitung_1"]);
  assert.deepEqual(await endeVon(srv, id), { status: "failed", grund: "result-unknown:start-no-status" });
});

test("Bricht der Kunde ab, bevor Telnyx den Anruf gemeldet hat, ist der Anruf sofort abgebrochen, und die Antwort sagt, dass noch nichts aufgelegt ist", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAn(srv, ZIEL);

  const { status, line_hangup_confirmed: aufgelegt, hangup_attempted: versucht } = await brichAb(srv, callId);

  assert.deepEqual({ status, aufgelegt, versucht }, { status: "cancelled", aufgelegt: false, versucht: false });
  assert.equal(anbieter.beendetGespraech("conv_1"), false, "Löschauftrag an ElevenLabs, der keinen Anruf beendet");
  assert.deepEqual(await endeVon(srv, callId), { status: "cancelled", grund: null });
});

test("Meldet Telnyx einen schon abgebrochenen Anruf, legt Hermes ihn auf und wiederholt das, wenn Telnyx das erste Auflegen mit 500 ablehnt", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...SCHNELL_WIEDERHOLEN }, auflegeantworten: [500] });
  await brichAb(hermes.srv, await starteAnrufAn(hermes.srv, ZIEL));

  assert.equal(await melde(hermes, { typ: "call.initiated" }), 200);
  assert.equal(befehleAn(hermes.anbieter, "leitung_1") > 0, true, "nach der Meldung geht ein Auflegebefehl an Telnyx");

  await bisBefehle(t, hermes, { leitung: "leitung_1", anzahl: 2 });
});

test("Bestätigt Telnyx das Ende eines abgebrochenen Anrufs, wiederholt Hermes das Auflegen nicht mehr", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...SCHNELL_WIEDERHOLEN } });
  const { srv, anbieter } = hermes;
  await brichAb(srv, await starteAnrufAn(srv, ZIEL));
  await brichAb(srv, await starteAnrufAn(srv, ANDERES_ZIEL));
  assert.equal(await melde(hermes, { typ: "call.initiated", leitung: "leitung_1" }), 200);
  assert.equal(befehleAn(anbieter, "leitung_1") > 0, true, "nach der ersten Meldung geht ein Auflegebefehl an Telnyx");

  assert.equal(await melde(hermes, { typ: "call.hangup", leitung: "leitung_1", ursache: NACH_GESPRAECH_AUFGELEGT }), 200);
  assert.equal(await melde(hermes, { typ: "call.initiated", leitung: "leitung_ohne_ende", an: ANDERES_ZIEL }), 200);
  await bisBefehle(t, hermes, { leitung: "leitung_ohne_ende", anzahl: 3 });
  const nachDerBestaetigung = befehleAn(anbieter, "leitung_1");
  await bisBefehle(t, hermes, { leitung: "leitung_ohne_ende", anzahl: 7 });

  assert.equal(befehleAn(anbieter, "leitung_1"), nachDerBestaetigung, "die Leitung ohne Bestätigung wurde weiter aufgelegt, die bestätigte darf es nicht werden");
});

test("Kommt nach dem Ende eines Gesprächs verspätet die Meldung, dass Telnyx die Leitungen verbunden hat, bestätigt Hermes sie und legt nicht noch einmal auf", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  await starteAnrufAn(hermes.srv, ZIEL);
  assert.equal(await melde(hermes, { typ: "call.answered" }), 200);
  assert.equal(await melde(hermes, { typ: "call.hangup", ursache: NACH_GESPRAECH_AUFGELEGT }), 200);

  assert.equal(await melde(hermes, { typ: "call.bridged" }), 200);

  assert.deepEqual(hermes.anbieter.aufgelegteLeitungen(), []);
});

test("Bricht der Kunde ein laufendes Gespräch ab, legt Hermes auf, und der Anruf bleibt abgebrochen, auch wenn Telnyx den Angerufenen als Auflegenden nennt", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const { srv, anbieter } = hermes;
  const callId = await starteAnrufAn(srv, ZIEL);
  assert.equal(await melde(hermes, { typ: "call.answered" }), 200);

  await brichAb(srv, callId);
  assert.deepEqual(anbieter.aufgelegteLeitungen(), ["leitung_1"]);
  assert.equal(await melde(hermes, { typ: "call.hangup", ursache: NACH_GESPRAECH_AUFGELEGT }), 200);

  assert.deepEqual(await endeVon(srv, callId), { status: "cancelled", grund: null });
});

test("Kann Hermes den Anruf zu einer bekannten Leitung nicht lesen, legt es nicht auf, sondern antwortet 503", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAn(hermes.srv, ZIEL);
  assert.equal(await melde(hermes, { typ: "call.initiated" }), 200);
  const stoerung = await stoereDatenbank(t, hermes.srv.sql, lesenDesAnrufs(callId));

  const waehrendDerStoerung = await melde(hermes, { typ: "call.answered" });
  await stoerung.beheben();

  assert.equal(waehrendDerStoerung, 503);
  assert.deepEqual(hermes.anbieter.aufgelegteLeitungen(), []);
});

test("Kann Hermes das Auflegen eines abgebrochenen Anrufs nicht speichern und so nicht selbst wiederholen, antwortet es 503, und die nächste Meldung von Telnyx legt erneut auf", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const { srv, anbieter } = hermes;
  await brichAb(srv, await starteAnrufAn(srv, ZIEL));
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "leitung_auflegen", bei: "INSERT" });

  const waehrendDerStoerung = await melde(hermes, { typ: "call.initiated" });
  await stoerung.beheben();
  const danach = await melde(hermes, { typ: "call.initiated" });

  assert.deepEqual({ waehrendDerStoerung, danach }, { waehrendDerStoerung: 503, danach: 200 });
  assert.deepEqual(anbieter.aufgelegteLeitungen(), ["leitung_1", "leitung_1"]);
});

test("Kann Hermes den Abbruch eines Gesprächs erst fünf Minuten später speichern, weil die Datenbank gestört war, gilt der Anruf als geführtes Gespräch, und der Kunde zahlt nur die Minute bis zum Abbruch", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, AUFLEGEN_ERNEUT_MS: "10" }, auflegeantworten: [422, 422] });
  const { srv, anbieter } = hermes;
  await srv.hintergrund.anhalten();
  await uhrAnhalten(srv);
  const callId = await starteAnrufAn(srv, ZIEL);
  const { startedAt } = (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);
  assert.equal(await melde(hermes, { typ: "call.answered", um: startedAt }), 200);

  const stoerung = await stoereDatenbank(t, srv.sql, speichernDesEndes(callId));
  await brichAb(srv, callId);
  await stoerung.beheben();
  assert.deepEqual(anbieter.aufgelegteLeitungen(), ["leitung_1"], "aufgelegt wird trotz der Störung");
  assert.deepEqual(await endeVon(srv, callId), { status: "active", grund: null }, "das Ende ist noch nicht gespeichert");

  await uhrVorstellen(srv, FUENF_MINUTEN_MS);
  await wiederholeFristenBis(t, srv, {
    was: "Hermes speichert das Ende des Anrufs",
    bedingung: async () => (await endeVon(srv, callId)).status !== "active",
  });

  const [{ status, failure_reason: grund, minuten }] = (await srv.sql(ENDE_SQL, [callId])).rows;
  assert.deepEqual({ status, grund, minuten }, { status: "completed", grund: null, minuten: 1 });
});
