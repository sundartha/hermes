import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { alleLeitungenFrei, EIGENE_NUMMER, JE_AUFTRAG_EINE_EIGENE, NEUER_WEG, starteHermes, WERKZEUG_GEHEIMNIS } from "./elevenlabs-waehlt-hermes.js";
import { leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";

const ZEITGRENZE = { timeout: 120_000 };
const KUNDENFRAGE = "Welcher Tag passt dir?";
const ANTWORT = "Donnerstag um 15 Uhr passt.";
const RUECKFRAGEN = {
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  CONSULT_WAIT_MS: "300",
  CONSULT_OPEN_MS: "120000",
  EL_CONSULT_DELIVERY_MS: "3000",
  EL_CONSULT_ACK_MS: "3000",
  EL_CONSULT_ANSWER_MS: "15000",
};
const ALLE_PLAETZE_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || nr, 'elevenlabs', 't_voll_' || nr, 'infinity' FROM generate_series(1, 4) AS nr`;
const PLAETZE_FREIGEBEN_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'voll_%'";

const hermes = await starteHermes(dateiKontext(), { gespraechskennung: JE_AUFTRAG_EINE_EIGENE, env: { ...NEUER_WEG, ...RUECKFRAGEN } });
const { srv, anbieter } = hermes;

beforeEach(() => alleLeitungenFrei(srv));

const werkzeug = async (name, angaben) => readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, angaben)));

const auftraegeAn = (ziel) => anbieter.elevenLabsAuftraege().filter(({ to_number: an }) => an === ziel);

async function anrufMit(callId) {
  const { calls } = await srv.leseSpeicher();
  return calls.find(({ id }) => id === callId);
}

async function anrufMitOffenerFrage(ziel) {
  const ergebnis = await werkzeug("place_call", {
    to: ziel,
    objective: "Termin vereinbaren",
    opening_sentence: "Es geht um Folgendes: Termin vereinbaren.",
    language: "de",
    context: { open_questions: [KUNDENFRAGE] },
  });
  const callId = ergebnis.structuredContent?.call_id;
  assert.ok(callId, `Vorbedingung: place_call legt einen Anruf an (${JSON.stringify(ergebnis)})`);
  const { consults: [{ id: eventId }] } = await anrufMit(callId);
  return { callId, eventId, ziel };
}

async function kundeAntwortet({ callId, eventId }) {
  const ergebnis = await werkzeug("answer_consult", { call_id: callId, event_id: eventId, answers: [ANTWORT] });
  assert.equal(ergebnis.structuredContent?.accepted, true, JSON.stringify(ergebnis));
}

async function hebtAb({ callId, ziel }) {
  const meldung = leitungsmeldung(hermes.signer, { typ: "call.answered", leitung: `leitung_${callId}`, von: EIGENE_NUMMER, an: ziel });
  assert.equal(await stelleMeldungZu(srv, meldung), 200);
}

async function agentFragt({ callId }, question) {
  const { elevenlabsConversationId } = await anrufMit(callId);
  const antwort = await abrufMitFrist(`${srv.localUrl}/webhooks/elevenlabs/consult`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hermes-tool-token": WERKZEUG_GEHEIMNIS },
    body: JSON.stringify({ conversation_id: elevenlabsConversationId, question }),
  });
  assert.equal(antwort.status, 200);
  return antwort.json();
}

test("Beantwortet der Kunde eine offene Frage, während es klingelt, bekommt der Agent die Antwort im Gespräch über get_consult", ZEITGRENZE, async () => {
  const frage = await anrufMitOffenerFrage("+4915112997477");
  await kundeAntwortet(frage);
  await hebtAb(frage);

  const { status, answer } = await agentFragt(frage, KUNDENFRAGE);

  assert.equal(status, "answered", answer);
  assert.ok(answer.includes(ANTWORT), `Antwort an den Agenten: ${answer}`);
});

test("Ist die Frage beim Abheben noch offen, bekommt der Agent über get_consult die Antwort, die der Kunde im Gespräch darauf gibt", ZEITGRENZE, async () => {
  const frage = await anrufMitOffenerFrage("+4915112997478");
  await hebtAb(frage);

  const [{ status, answer }] = await Promise.all([agentFragt(frage, KUNDENFRAGE), kundeAntwortet(frage)]);

  assert.equal(status, "answered", answer);
  assert.ok(answer.includes(ANTWORT), `Antwort an den Agenten: ${answer}`);
});

test("Antwortet der Kunde schon, bevor der Anruf startet, steht die Antwort im Auftrag an ElevenLabs, und get_consult nennt sie nicht noch einmal als Antwort auf eine andere Frage", ZEITGRENZE, async (t) => {
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);
  const frage = await anrufMitOffenerFrage("+4915112997479");
  await kundeAntwortet(frage);
  assert.equal(auftraegeAn(frage.ziel).length, 0, "Vorbedingung: Der Anruf wartet auf eine Leitung");
  await srv.sql(PLAETZE_FREIGEBEN_SQL);
  await srv.warteBis(t, async () => Boolean((await anrufMit(frage.callId)).elevenlabsConversationId), [anbieter.ereignisse]);
  await hebtAb(frage);

  const { answer } = await agentFragt(frage, "Soll ich auch nach dem Preis fragen?");

  const [{ conversation_initiation_client_data: inhalt }] = auftraegeAn(frage.ziel);
  assert.ok(inhalt.dynamic_variables.background.includes(ANTWORT), `Hintergrund im Auftrag: ${inhalt.dynamic_variables.background}`);
  assert.equal(answer.includes(ANTWORT), false, `Antwort an den Agenten: ${answer}`);
});
