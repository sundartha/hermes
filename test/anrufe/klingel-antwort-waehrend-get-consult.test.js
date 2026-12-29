import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import express from "express";

process.env.CONSULT_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.IN_CALL_CONSULT_ENABLED = "true";

const { config } = await import("../../src/config.ts");
const { makeElevenLabsWebhookRoutes } = await import("../../src/anrufe/routen/webhooks-elevenlabs.ts");
const { KLINGEL_WERKZEUG_TOKEN } = await import("../gemeinsam/erfundene-geheimnisse.js");
const { abrufMitFrist } = await import("../gemeinsam/antwortfrist.mjs");
const { BOOTSTRAP_TENANT_ID, makePgTestStore } = await import("../pg-helpers.js");

const KONVERSATION = "conv_10122_antwort_waehrend_abruf";
const KLINGEL_FRAGE = "Welcher Termin passt?";
const FRAGE_DES_AGENTEN = "Passt Donnerstag?";
const ANTWORT_DES_KUNDEN = "Donnerstag um 15 Uhr passt.";
const HTTP_OK = 200;

config.voice.elevenLabsToolToken = KLINGEL_WERKZEUG_TOKEN;

async function anrufMitOffenerKlingelfrage(store) {
  const call = store.createCall({
    direction: "outbound",
    from: "+4930555000330",
    to: "+4915112349941",
    goal: "Termin vereinbaren",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
  });
  Object.assign(call, {
    status: "active",
    elevenlabsConversationId: KONVERSATION,
    elBoundAt: "2026-01-01T10:00:00.000Z",
    context: { key_facts: [] },
    consults: [{ id: "c0", seq: 0, questions: [KLINGEL_FRAGE], status: "open", askedAt: "2026-01-01T09:58:00.000Z", answeredAt: null, answeredFacts: 0 }],
  });
  await store.persistCall(call.id);
  return call.id;
}

function kundeAntwortetNachDemLesen(store) {
  return Object.assign(Object.create(store), {
    resolveProfile: () => ({ allowConsult: true }),
    leseCall: async (callId) => {
      const gelesen = structuredClone(await store.leseCall(callId));
      const { outcome } = await store.answerConsult(callId, { eventId: "c0", facts: [ANTWORT_DES_KUNDEN], nowMs: Date.parse("2026-01-01T10:01:00.000Z"), openMs: 60_000 });
      assert.equal(outcome, "accepted", "Vorbedingung: die Antwort des Kunden wird gespeichert");
      return gelesen;
    },
  });
}

async function agentFragt(router) {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = http.createServer(app);
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/webhooks/elevenlabs/consult`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-hermes-tool-token": KLINGEL_WERKZEUG_TOKEN },
      body: JSON.stringify({ conversation_id: KONVERSATION, question: FRAGE_DES_AGENTEN }),
    });
    return { status: antwort.status, body: await antwort.json() };
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

test("Antwortet der Kunde, während Hermes die Nachfrage des Agenten schon bearbeitet, bekommt der Agent diese Antwort, und der Kunde wird nicht noch einmal gefragt", async () => {
  const { store } = await makePgTestStore();
  const callId = await anrufMitOffenerKlingelfrage(store);
  const router = makeElevenLabsWebhookRoutes({
    store: kundeAntwortetNachDemLesen(store),
    config,
    onConsultRaised: async ({ question }) => {
      await store.emitConsult(callId, [question]);
      return { kind: "timeout", facts: [], reason: "not_delivered" };
    },
    onOpeningAwaited: async () => ({ kind: "timeout", facts: [], reason: "timeout" }),
    auditFor: () => () => {},
  });

  const { status, body } = await agentFragt(router);

  const { consults } = await store.leseCall(callId);
  assert.deepEqual(
    { status, ergebnis: body.status, gestellteFragen: consults.flatMap(({ questions }) => questions) },
    { status: HTTP_OK, ergebnis: "answered", gestellteFragen: [KLINGEL_FRAGE] },
  );
  assert.ok(body.answer.includes(ANTWORT_DES_KUNDEN), `erwartet die Antwort „${ANTWORT_DES_KUNDEN}“, erhalten: ${body.answer}`);
});
