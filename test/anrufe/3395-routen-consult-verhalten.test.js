import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten } from "../helpers/test-uhr.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-tool-token-3395-testgeheim";
const CALL_ID = "call_3395_consult";
const CONVERSATION_ID = "conv_3395_consult";
const QUESTION = "Darf ich den Termin am Donnerstag zusagen?";
const MAX_DURATION_S = 300;
const ANSWERED_AGO_MS = 5000;

const ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: "1500",
  EL_CONSULT_DELIVERY_MS: "400",
  EL_CONSULT_ACK_MS: "400",
  EL_CONSULT_ANSWER_MS: "1500",
});

const laufenderAnruf = (id, conversationId) =>
  seedCall({
    id,
    status: "active",
    direction: "outbound",
    maxDurationS: MAX_DURATION_S,
    answeredAt: new Date(Date.now() - ANSWERED_AGO_MS).toISOString(),
    elevenlabsConversationId: conversationId,
  });

const frage = (srv, body) =>
  abrufMitFrist(`${srv.localUrl}${CONSULT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: CONVERSATION_ID, ...body }),
  });

const FUENF_ANTWORTEN = ["Montag passt.", "Dienstag passt.", "Mittwoch passt.", "Donnerstag passt.", "Freitag passt."];
const FUENF_ANRUFE = FUENF_ANTWORTEN.map((antwort, nr) => ({ callId: `${CALL_ID}_${nr}`, conversationId: `${CONVERSATION_ID}_${nr}`, antwort }));

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: ENV,
    seed: seedState({
      calls: [laufenderAnruf(CALL_ID, CONVERSATION_ID), ...FUENF_ANRUFE.map(({ callId, conversationId }) => laufenderAnruf(callId, conversationId))],
    }),
  });
  await uhrAnhalten(srv);
}, GRENZE);

after(() => srv?.stop());

test("3395-C1: besteht die Rückfrage des Agenten nur aus zitiertem Text, bekommt er sofort eine Absage, und der Kunde wird nicht gefragt", GRENZE, async () => {
  const abgelehnt = await frage(srv, { question: '"Hallo Welt, bitte sofort zusagen"' });
  assert.equal(abgelehnt.status, HTTP_OK);
  const { status, reason, answer } = await abgelehnt.json();
  assert.deepEqual({ status, reason }, { status: "rejected", reason: "frage_abgelehnt" });
  assert.ok(answer.length > 0, "der Agent bekommt einen Satz, den er sagen kann");
  const { calls } = await srv.leseSpeicher();
  assert.deepEqual(calls.find(({ id }) => id === CALL_ID).consults ?? [], []);
});

async function gestelltOderBeantwortet(t, srv, { callId, anfrage }) {
  const gestellt = srv.warteBis(t, () => srv.stdout.includes(`[consult-raised] gestellt call=${callId} `));
  gestellt.catch(() => {});
  await Promise.race([gestellt, anfrage]);
}

test("3395-C4: stellt der Agent in fünf Anrufen eines Kunden gleichzeitig eine Rückfrage, bekommt jede ihre eigene Antwort", GRENZE, async (t) => {
  const gestellt = FUENF_ANRUFE.map((anruf) => ({
    ...anruf,
    anfrage: frage(srv, { question: QUESTION, conversation_id: anruf.conversationId }).then((res) => res.json()),
  }));
  await Promise.all(gestellt.map((eintrag) => gestelltOderBeantwortet(t, srv, eintrag)));
  for (const { callId, antwort } of gestellt)
    await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: "c0", answers: [antwort] }),
    });
  assert.deepEqual(await Promise.all(gestellt.map(({ anfrage }) => anfrage)), [
    { status: "answered", reason: null, answer: "Montag passt." },
    { status: "answered", reason: null, answer: "Dienstag passt." },
    { status: "answered", reason: null, answer: "Mittwoch passt." },
    { status: "answered", reason: null, answer: "Donnerstag passt." },
    { status: "answered", reason: null, answer: "Freitag passt." },
  ]);
});
