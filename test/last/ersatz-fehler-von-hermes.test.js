import assert from "node:assert/strict";
import test from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS, ERSATZ_WERKZEUG_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import { alleStripeMeldungenZugestellt, kaufeAmErsatz } from "./ersatz-kauf-melden.js";
import { antworteMit, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein } from "./ersatz-starten.js";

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

async function fehlerNachEinemGespraech(t, { betrifft, antworten }) {
  const offen = [...antworten];
  const hermes = await starteEmpfaenger(t, (meldung, antwort) => {
    const naechste = betrifft(meldung) ? (offen.shift() ?? 200) : 200;
    return naechste === KEINE ? antwort.destroy() : antworteMit(antwort, naechste);
  });
  const ersatz = await starteErsatz(
    t,
    { HERMES_ADRESSE: hermes.url, ELEVENLABS_AGENT_ID: AGENT, ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN, ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS },
    { gespraechMs: 1, rueckfrageAnteil: 100 },
  );
  await waehleAngerufenen(ersatz, { callId: "fehler", von: HERMES_NUMMER, ziel: GEGENUEBER });
  await waehleElBein(ersatz, { callId: "fehler", von: HERMES_NUMMER, agentId: AGENT, token: "bindung-fehler" });
  await warteAufMeldungen(t, hermes, {
    worauf: `das Ende des Gesprächs und ${antworten.length} Zustellungen, die Hermes mit ${antworten.join(", ")} beantwortet`,
    bedingung: (meldungen) => meldungen.some(istAuflegen) && meldungen.filter(betrifft).length >= antworten.length,
  });
  return (await ersatz.status()).fehlerVonHermes;
}

const nachAntwort = (links, rechts) => String(links.antwort).localeCompare(String(rechts.antwort));

for (const [fall, betrifft, antworten, erwartet] of [
  ["eine Rückfrage aus dem Gespräch einmal mit 503", anPfad(RUECKFRAGE_PFAD), [503], { pfad: RUECKFRAGE_PFAD, antwort: 503, anzahl: 1 }],
  ["die Bindung eines Gesprächs einmal mit 503", anPfad(BINDUNG_PFAD), [503], { pfad: BINDUNG_PFAD, antwort: 503, anzahl: 1 }],
  ["ein Anrufereignis zweimal mit 503 und nimmt es dann an", istAuflegen, [503, 503, 200], { pfad: EREIGNIS_PFAD, antwort: 503, anzahl: 2 }],
  ["die Meldung eines fertigen Gesprächs mit 503 und nimmt sie beim zweiten Versuch an", anPfad(GESPRAECH_PFAD), [503, 200], { pfad: GESPRAECH_PFAD, antwort: 503, anzahl: 1 }],
]) {
  test(`Beantwortet Hermes ${fall}, nennt /status am Ersatz-Server den Pfad ohne Abfrage und jeden Versuch mit 503`, ZEITGRENZE, async (t) => {
    assert.deepEqual(await fehlerNachEinemGespraech(t, { betrifft, antworten }), [erwartet]);
  });
}

test("Beantwortet Hermes eine Stripe-Meldung mit 503 und nimmt sie beim zweiten Versuch an, nennt /status am Ersatz-Server diesen 503", ZEITGRENZE, async (t) => {
  const { ersatz } = await kaufeAmErsatz(t, [503, 200]);
  await alleStripeMeldungenZugestellt(ersatz);
  assert.deepEqual((await ersatz.status()).fehlerVonHermes, [{ pfad: "/webhooks/stripe", antwort: 503, anzahl: 1 }]);
});

test("Antwortet Hermes auf denselben Aufruf erst mit 503, dann mit 502, dann gar nicht, nennt /status am Ersatz-Server alle drei getrennt", ZEITGRENZE, async (t) => {
  const fehler = await fehlerNachEinemGespraech(t, { betrifft: istAuflegen, antworten: [503, 502, KEINE, 200] });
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
  assert.deepEqual(await fehlerNachEinemGespraech(t, { betrifft: anPfad(RUECKFRAGE_PFAD), antworten: [404] }), []);
});
