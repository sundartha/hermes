import assert from "node:assert/strict";
import { before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { starteGeteiltesHermes } from "./elevenlabs-waehlt-geteilt.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE = { timeout: 120_000 };
const ANDERES_ZIEL = "+4915112997489";
const ABGEBROCHENES_ZIEL = "+4915112997488";
const NIE_ANGERUFEN = "+4915112997487";
const OHNE_ENDE = "leitung_ohne_ende";
const AUFTRAG_FRIST_MS = 20_000;
const FUENF_MINUTEN_MS = 300_000;

let geteilt;
before(async (t) => {
  geteilt = await starteGeteiltesHermes(t, { kennung: "auflegen_9974", faelle: 12, env: { WEBHOOK_ZUSTELLUNG_SECRET } });
});

async function endeVon(srv, callId) {
  const [{ status, failure_reason: grund }] = (await srv.sql(ENDE_SQL, [callId])).rows;
  return { status, grund };
}

const WARTEZEIT_VORBEI_SQL = "UPDATE leitung_auflegen SET faellig_um = now() - interval '1 second'";

async function naechsterFaelligerTakt(srv) {
  await srv.sql(WARTEZEIT_VORBEI_SQL);
  await srv.hintergrund.starte("fristen");
}

test("Meldet Telnyx über die eigene Verbindung einen Anruf, den Hermes nicht kennt, legt Hermes ihn auf", ZEITGRENZE, async () => {
  const fall = await geteilt.naechsterFall();

  assert.equal(await fall.melde({ typ: "call.initiated" }), 200);

  assert.deepEqual(fall.aufgelegt(), [fall.leitung]);
});

test("Scheitert das Auflegen eines unbekannten Anrufs, antwortet Hermes 503, und wenn Telnyx dieselbe Meldung wiederholt, legt Hermes erneut auf", ZEITGRENZE, async () => {
  const fall = await geteilt.naechsterFall({ beimAuflegen: [500] });
  const meldung = fall.meldungZu({ typ: "call.answered" });

  assert.equal(await stelleMeldungZu(fall.srv, meldung), 503, "das Auflegen ist gescheitert");
  assert.equal(await stelleMeldungZu(fall.srv, meldung), 200, "das Auflegen ist gelungen");

  assert.deepEqual(fall.aufgelegt(), [fall.leitung, fall.leitung]);
});

test("Kommt ein unbekannter Anruf über eine fremde Verbindung, etwa ein eingehender, legt Hermes ihn nicht auf", ZEITGRENZE, async () => {
  const fall = await geteilt.naechsterFall();

  assert.equal(await fall.melde({ typ: "call.initiated", verbindung: "fremde_verbindung", von: fall.ziel, an: fall.kunde.e164 }), 200);

  assert.deepEqual(fall.aufgelegt(), []);
});

test("Antwortet ElevenLabs nicht rechtzeitig auf den Auftrag und wählt trotzdem, legt Hermes auf, und der Anruf bleibt mit unklarem Start beendet", ZEITGRENZE, async (t) => {
  const tor = Promise.withResolvers();
  t.after(() => tor.resolve());
  const fall = await geteilt.naechsterFall({ startantwort: () => tor.promise });
  const { srv } = fall;
  const start = fall.starte();
  await srv.warteBis(t, () => fall.auftraege().length === 1, [fall.anbieter.ereignisse]);
  await uhrVorstellen(srv, AUFTRAG_FRIST_MS);
  await start;
  const [{ id, startedAt }] = await fall.anrufe();

  assert.equal(await fall.melde({ typ: "call.initiated", um: startedAt }), 200);

  assert.deepEqual(fall.aufgelegt(), [fall.leitung]);
  assert.deepEqual(await endeVon(srv, id), { status: "failed", grund: "result-unknown:start-no-status" });
});

test("Bricht der Kunde ab, bevor Telnyx den Anruf gemeldet hat, ist der Anruf sofort abgebrochen, und die Antwort sagt, dass noch nichts aufgelegt ist", ZEITGRENZE, async () => {
  const fall = await geteilt.naechsterFall();
  const callId = await fall.starteAngenommen();

  const { status, line_hangup_confirmed: aufgelegt, hangup_attempted: versucht } = await fall.brichAb(callId);

  assert.deepEqual({ status, aufgelegt, versucht }, { status: "cancelled", aufgelegt: false, versucht: false });
  assert.equal(fall.anbieter.beendetGespraech(fall.gespraech), false, "Löschauftrag an ElevenLabs, der keinen Anruf beendet");
  assert.deepEqual(await endeVon(fall.srv, callId), { status: "cancelled", grund: null });
});

test("Meldet Telnyx einen schon abgebrochenen Anruf, legt Hermes ihn auf und wiederholt das, wenn Telnyx das erste Auflegen mit 500 ablehnt", ZEITGRENZE, async () => {
  const fall = await geteilt.naechsterFall({ beimAuflegen: [500] });
  await fall.brichAb(await fall.starteAngenommen());

  assert.equal(await fall.melde({ typ: "call.initiated" }), 200);
  assert.deepEqual(fall.aufgelegt(), [fall.leitung], "nach der Meldung geht ein Auflegebefehl an Telnyx");
  await naechsterFaelligerTakt(fall.srv);

  assert.deepEqual(fall.aufgelegt(), [fall.leitung, fall.leitung], "nach der abgelehnten Anfrage folgt ein zweiter Auflegebefehl");
});

test("Bestätigt Telnyx das Ende eines abgebrochenen Anrufs, wiederholt Hermes das Auflegen nicht mehr", ZEITGRENZE, async () => {
  const fall = await geteilt.naechsterFall();
  await fall.brichAb(await fall.starteAngenommen());
  await fall.brichAb(await fall.starteAngenommen(ANDERES_ZIEL));
  assert.equal(await fall.melde({ typ: "call.initiated" }), 200);
  assert.deepEqual(fall.aufgelegt(), [fall.leitung], "nach der ersten Meldung geht ein Auflegebefehl an Telnyx");

  assert.equal(await fall.melde({ typ: "call.hangup", ursache: NACH_GESPRAECH_AUFGELEGT }), 200);
  assert.equal(await fall.melde({ typ: "call.initiated", leitung: OHNE_ENDE, an: ANDERES_ZIEL }), 200);
  await naechsterFaelligerTakt(fall.srv);
  await naechsterFaelligerTakt(fall.srv);

  assert.deepEqual(fall.aufgelegt(OHNE_ENDE), [OHNE_ENDE, OHNE_ENDE, OHNE_ENDE], "die Leitung ohne Bestätigung wird weiter aufgelegt");
  assert.deepEqual(fall.aufgelegt(), [fall.leitung], "die bestätigte Leitung wird nicht noch einmal aufgelegt");
});

test("Kommt nach dem Ende eines Gesprächs verspätet die Meldung, dass Telnyx die Leitungen verbunden hat, bestätigt Hermes sie und legt nicht noch einmal auf", ZEITGRENZE, async () => {
  const fall = await geteilt.naechsterFall();
  await fall.starteAngenommen();
  assert.equal(await fall.melde({ typ: "call.answered" }), 200);
  assert.equal(await fall.melde({ typ: "call.hangup", ursache: NACH_GESPRAECH_AUFGELEGT }), 200);

  assert.equal(await fall.melde({ typ: "call.bridged" }), 200);

  assert.deepEqual(fall.aufgelegt(), []);
});

test("Bricht der Kunde ein laufendes Gespräch ab, legt Hermes auf, und der Anruf bleibt abgebrochen, auch wenn Telnyx den Angerufenen als Auflegenden nennt", ZEITGRENZE, async () => {
  const fall = await geteilt.naechsterFall();
  const { srv } = fall;
  const callId = await fall.starteAngenommen();
  assert.equal(await fall.melde({ typ: "call.answered" }), 200);

  await fall.brichAb(callId);
  assert.deepEqual(fall.aufgelegt(), [fall.leitung]);
  assert.equal(await fall.melde({ typ: "call.hangup", ursache: NACH_GESPRAECH_AUFGELEGT }), 200);

  assert.deepEqual(await endeVon(srv, callId), { status: "cancelled", grund: null });
});

test("Kann Hermes den Anruf zu einer bekannten Leitung nicht lesen, legt es nicht auf, sondern antwortet 503", ZEITGRENZE, async (t) => {
  const fall = await geteilt.naechsterFall();
  const callId = await fall.starteAngenommen();
  assert.equal(await fall.melde({ typ: "call.initiated" }), 200);
  const stoerung = await stoereDatenbank(t, fall.srv.sql, lesenDesAnrufs(callId));

  const waehrendDerStoerung = await fall.melde({ typ: "call.answered" });
  await stoerung.beheben();

  assert.equal(waehrendDerStoerung, 503);
  assert.deepEqual(fall.aufgelegt(), []);
});

test("Kann Hermes das Auflegen eines abgebrochenen Anrufs nicht speichern und so nicht selbst wiederholen, antwortet es 503, und die nächste Meldung von Telnyx legt erneut auf", ZEITGRENZE, async (t) => {
  const fall = await geteilt.naechsterFall();
  const { srv } = fall;
  await fall.brichAb(await fall.starteAngenommen());
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "leitung_auflegen", bei: "INSERT", wenn: `NEW.leitung = '${fall.leitung}'` });

  const waehrendDerStoerung = await fall.melde({ typ: "call.initiated" });
  await stoerung.beheben();
  const danach = await fall.melde({ typ: "call.initiated" });

  assert.deepEqual({ waehrendDerStoerung, danach }, { waehrendDerStoerung: 503, danach: 200 });
  assert.deepEqual(fall.aufgelegt(), [fall.leitung, fall.leitung]);
});

test("Kann Hermes den Abbruch eines Gesprächs erst fünf Minuten später speichern, weil die Datenbank gestört war, gilt der Anruf als geführtes Gespräch, und der Kunde zahlt nur die Minute bis zum Abbruch", ZEITGRENZE, async (t) => {
  const fall = await geteilt.naechsterFall({ beimAuflegen: [422, 422] });
  const { srv } = fall;
  const callId = await fall.starteAngenommen();
  const [{ startedAt }] = await fall.anrufe();
  assert.equal(await fall.melde({ typ: "call.answered", um: startedAt }), 200);

  const stoerung = await stoereDatenbank(t, srv.sql, speichernDesEndes(callId));
  await fall.brichAb(callId);
  await stoerung.beheben();
  assert.deepEqual(fall.aufgelegt(), [fall.leitung], "aufgelegt wird trotz der Störung");
  assert.deepEqual(await endeVon(srv, callId), { status: "active", grund: null }, "das Ende ist noch nicht gespeichert");

  await uhrVorstellen(srv, FUENF_MINUTEN_MS);
  await naechsterFaelligerTakt(srv);

  const [{ status, failure_reason: grund, minuten }] = (await srv.sql(ENDE_SQL, [callId])).rows;
  assert.deepEqual({ status, grund, minuten }, { status: "completed", grund: null, minuten: 1 });
});

let heutigeMethode;
before(async (t) => {
  const { srv: neuerWeg, signer, anbieter } = await starteHermes(t, { env: NEUER_WEG });
  const { koerper } = await starteAnruf(neuerWeg, ABGEBROCHENES_ZIEL);
  await abrufMitFrist(`${neuerWeg.localUrl}/api/calls/${koerper.callId}/cancel`, { method: "POST" });
  await neuerWeg.hintergrund.abwarten();
  const srv = await neuerWeg.neustart({ env: { OUTBOUND_WEG: "telnyx_vorspann" } });
  t.after(() => srv.stop());
  heutigeMethode = {
    meldeGewaehlt: (leitung, an) => stelleMeldungZu(srv, leitungsmeldung(signer, { typ: "call.initiated", leitung, von: EIGENE_NUMMER, an })),
    aufgelegt: (gesucht) => anbieter.aufgelegteLeitungen().filter((leitung) => leitung === gesucht),
  };
});

test("Wählt ein Server neue Anrufe auf der heutigen Methode, legt er einen unbekannten Anruf nicht auf", ZEITGRENZE, async () => {
  assert.equal(await heutigeMethode.meldeGewaehlt("leitung_unbekannt", NIE_ANGERUFEN), 200);

  assert.deepEqual(heutigeMethode.aufgelegt("leitung_unbekannt"), []);
});

test("Wählt ein Server neue Anrufe auf der heutigen Methode, legt er einen abgebrochenen Anruf auf, den ElevenLabs vorher noch gewählt hat", ZEITGRENZE, async () => {
  assert.equal(await heutigeMethode.meldeGewaehlt("leitung_abgebrochen", ABGEBROCHENES_ZIEL), 200);

  assert.deepEqual(heutigeMethode.aufgelegt("leitung_abgebrochen"), ["leitung_abgebrochen"]);
});
