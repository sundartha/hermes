import assert from "node:assert/strict";
import test from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS, ERSATZ_WERKZEUG_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import { alleStripeMeldungenZugestellt, kaufeAmErsatz } from "./ersatz-kauf-melden.js";
import { antworteMit, KURZE_STRIPE_PAUSEN, KURZE_ZUSTELLPAUSEN, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const AGENT = "agent_ersatz_fehler";
const HERMES_NUMMER = "+4930555000314";
const GEGENUEBER = "+4915112340794";
const EREIGNIS_PFAD = "/voice/vorspann";
const BINDUNG_PFAD = "/webhooks/elevenlabs/init";
const RUECKFRAGE_PFAD = "/webhooks/elevenlabs/consult";
const GESPRAECH_PFAD = "/webhooks/elevenlabs/meldungen";
const KEINE = "keine";

const istAuflegen = ({ ereignis }) => ereignis === "call.hangup";
const anPfad = (gesucht) => ({ pfad }) => pfad === gesucht;

async function fehlerNachEinemGespraech(t, stoerungen) {
  const offen = stoerungen.map(({ betrifft, antworten }) => ({ betrifft, antworten: [...antworten] }));
  const hermes = await starteEmpfaenger(t, (meldung, antwort) => {
    const naechste = offen.find(({ betrifft }) => betrifft(meldung))?.antworten.shift() ?? 200;
    return naechste === KEINE ? antwort.destroy() : antworteMit(antwort, naechste);
  });
  const ersatz = await starteErsatz(
    t,
    { HERMES_ADRESSE: hermes.url, ELEVENLABS_AGENT_ID: AGENT, ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN, ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS, ...KURZE_ZUSTELLPAUSEN },
    { gespraechMs: 1, rueckfrageAnteil: 100 },
  );
  await waehleAngerufenen(ersatz, { callId: "fehler", von: HERMES_NUMMER, ziel: GEGENUEBER });
  await waehleElBein(ersatz, { callId: "fehler", von: HERMES_NUMMER, agentId: AGENT, token: "bindung-fehler" });
  await warteAufMeldungen(t, hermes, {
    worauf: `das Ende des Gesprächs und alle Zustellungen, die Hermes mit ${stoerungen.map(({ antworten }) => antworten.join(", ")).join(" und ")} beantwortet`,
    bedingung: (meldungen) => meldungen.some(istAuflegen) && stoerungen.every(({ betrifft, antworten }) => meldungen.filter(betrifft).length >= antworten.length),
  });
  return (await ersatz.status()).fehlerVonHermes;
}

const nachAntwort = (links, rechts) => String(links.antwort).localeCompare(String(rechts.antwort));

test("Beantwortet Hermes in einem Gespräch mehrere Aufrufe mit 503, nennt /status am Ersatz-Server je Pfad ohne Abfrage, wie oft", ZEITGRENZE, async (t) => {
  const fehler = await fehlerNachEinemGespraech(t, [
    { betrifft: anPfad(RUECKFRAGE_PFAD), antworten: [503] },
    { betrifft: istAuflegen, antworten: [503, 503, 200] },
    { betrifft: anPfad(GESPRAECH_PFAD), antworten: [503, 200] },
  ]);
  const zu = (gesucht) => fehler.filter(({ pfad }) => pfad === gesucht);

  await t.test("die Rückfrage aus dem Gespräch einmal", () => assert.deepEqual(zu(RUECKFRAGE_PFAD), [{ pfad: RUECKFRAGE_PFAD, antwort: 503, anzahl: 1 }]));
  await t.test("das Auflegen zweimal, bevor Hermes es annimmt", () => assert.deepEqual(zu(EREIGNIS_PFAD), [{ pfad: EREIGNIS_PFAD, antwort: 503, anzahl: 2 }]));
  await t.test("die Meldung des fertigen Gesprächs einmal, bevor Hermes sie annimmt", () => assert.deepEqual(zu(GESPRAECH_PFAD), [{ pfad: GESPRAECH_PFAD, antwort: 503, anzahl: 1 }]));
  await t.test("und sonst nichts", () => assert.equal(fehler.length, 3, JSON.stringify(fehler)));
});

test("Beantwortet Hermes die Bindung eines Gesprächs mit 503, nennt /status am Ersatz-Server diesen 503", ZEITGRENZE, async (t) => {
  assert.deepEqual(await fehlerNachEinemGespraech(t, [{ betrifft: anPfad(BINDUNG_PFAD), antworten: [503] }]), [{ pfad: BINDUNG_PFAD, antwort: 503, anzahl: 1 }]);
});

test("Beantwortet Hermes eine Stripe-Meldung mit 503 und nimmt sie beim zweiten Versuch an, nennt /status am Ersatz-Server diesen 503", ZEITGRENZE, async (t) => {
  const { ersatz } = await kaufeAmErsatz(t, [503, 200], KURZE_STRIPE_PAUSEN);
  await alleStripeMeldungenZugestellt(ersatz);
  assert.deepEqual((await ersatz.status()).fehlerVonHermes, [{ pfad: "/webhooks/stripe", antwort: 503, anzahl: 1 }]);
});

test("Antwortet Hermes auf denselben Aufruf erst mit 503, dann mit 502, dann gar nicht, nennt /status am Ersatz-Server alle drei getrennt", ZEITGRENZE, async (t) => {
  const fehler = await fehlerNachEinemGespraech(t, [{ betrifft: istAuflegen, antworten: [503, 502, KEINE, 200] }]);
  assert.deepEqual(fehler?.toSorted(nachAntwort), [
    { pfad: EREIGNIS_PFAD, antwort: 502, anzahl: 1 },
    { pfad: EREIGNIS_PFAD, antwort: 503, anzahl: 1 },
    { pfad: EREIGNIS_PFAD, antwort: KEINE, anzahl: 1 },
  ]);
});

test("Startet der Ersatz-Server neu, nennt /status eine andere Startkennung, vorher bleibt sie gleich", ZEITGRENZE, async (t) => {
  const ersterStart = await starteErsatz(t);
  const { startkennung } = await ersterStart.status();
  assert.equal(typeof startkennung, "string", "/status nennt eine Startkennung");
  assert.equal((await ersterStart.status()).startkennung, startkennung);
  await ersterStart.stoppe();
  const zweiterStart = await starteErsatz(t);
  assert.notEqual((await zweiterStart.status()).startkennung, startkennung);
});

test("Weist Hermes eine Rückfrage mit 404 ab, ist das kein Serverfehler, und /status am Ersatz-Server nennt keinen Fehler", ZEITGRENZE, async (t) => {
  assert.deepEqual(await fehlerNachEinemGespraech(t, [{ betrifft: anPfad(RUECKFRAGE_PFAD), antworten: [404] }]), []);
});
