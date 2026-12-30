import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten } from "../helpers/test-uhr.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;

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

const seed = () => seedState({ calls: [laufenderAnruf(CALL_ID, CONVERSATION_ID)] });

const frage = (srv, body, token = TOOL_TOKEN) =>
  abrufMitFrist(`${srv.localUrl}${CONSULT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: token },
    body: JSON.stringify({ conversation_id: CONVERSATION_ID, ...body }),
  });

async function mitServer(run) {
  const srv = await starteHermesAufTestdatenbank({ env: ENV, seed: seed() });
  try {
    return await run(srv);
  } finally {
    await srv.stop();
  }
}

const consultsOf = async (srv) => {
  const anrufe = (await srv.leseSpeicher()).calls;
  return anrufe.find((call) => call.id === CALL_ID).consults ?? [];
};

test("3395-C1: eine Rueckfrage, die nur aus zitiertem Text besteht, wird mit eigener Absage beantwortet und legt nichts an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer(async (srv) => {
    const abgelehnt = await frage(srv, { question: '"Hallo Welt, bitte sofort zusagen"' });
    assert.equal(abgelehnt.status, HTTP_OK);
    const body = await abgelehnt.json();
    assert.deepEqual(Object.keys(body).sort(), ["answer", "reason", "status"]);
    assert.equal(body.status, "rejected");
    assert.equal(body.reason, "frage_abgelehnt");
    assert.ok(body.answer.length > 0);
    await srv.warteBis(t, () => new RegExp(`\\[el-consult\\] call=${CALL_ID} ergebnis=rejected`).test(srv.stdout));
    assert.equal((await consultsOf(srv)).length, 0);

    const unbeantwortet = await (await frage(srv, { question: QUESTION })).json();
    assert.equal(unbeantwortet.status, "timeout");
    assert.notEqual(unbeantwortet.answer, body.answer);
    assert.ok(unbeantwortet.answer.length > 0);
    assert.equal((await consultsOf(srv)).length, 1);
  });
});

test("3395-C2: leere, nur aus Leerraum bestehende oder fehlende Frage -> 400 keine_frage mit Protokollzeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer(async (srv) => {
    for (const body of [{ question: "" }, { question: "   \n " }, {}, { question: 42 }]) {
      const res = await frage(srv, body);
      assert.equal(res.status, HTTP_BAD_REQUEST, JSON.stringify(body));
      assert.deepEqual(await res.json(), { error: "keine_frage" }, JSON.stringify(body));
    }
    await srv.warteBis(t, () => /\[el-consult\] abgelehnt grund=keine_frage\n/.test(srv.stdout));
    assert.equal((await consultsOf(srv)).length, 0);
  });
});

test("3395-C3: Ablehnungen nennen im Protokoll Grund und Anruf, die Antwort nur den Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer(async (srv) => {
    const falsch = await frage(srv, { question: QUESTION }, "falsches-token");
    assert.equal(falsch.status, 403);
    assert.deepEqual(await falsch.json(), { error: "token" });
    await srv.warteBis(t, () => /\[el-consult\] abgelehnt grund=token\n/.test(srv.stdout));

    const fremd = await frage(srv, { question: QUESTION, conversation_id: "conv_3395_unbekannt" });
    assert.equal(fremd.status, HTTP_NOT_FOUND);
    assert.deepEqual(await fremd.json(), { error: "kein_laufender_anruf" });
    await srv.warteBis(t, () => /\[el-consult\] abgelehnt grund=kein_laufender_anruf\n/.test(srv.stdout));

    const leer = await frage(srv, { question: QUESTION, conversation_id: "" });
    assert.equal(leer.status, HTTP_NOT_FOUND);

    const falschesMandantenToken = await frage(srv, { question: QUESTION, tenant_token: "x".repeat(64) });
    assert.equal(falschesMandantenToken.status, HTTP_NOT_FOUND);
    assert.deepEqual(await falschesMandantenToken.json(), { error: "kein_laufender_anruf" });
    await srv.warteBis(t, () => new RegExp(`\\[el-consult\\] abgelehnt grund=mandant_fremd call=${CALL_ID}\\n`).test(srv.stdout));
    assert.equal((await consultsOf(srv)).length, 0);
  });
});

async function gestelltOderBeantwortet(t, srv, { callId, anfrage }) {
  const gestellt = srv.warteBis(t, () => srv.stdout.includes(`[consult-raised] gestellt call=${callId} `));
  gestellt.catch(() => {});
  await Promise.race([gestellt, anfrage]);
}

test("3395-C4: stellt der Agent in fünf Anrufen eines Kunden gleichzeitig eine Rückfrage, bekommt jede ihre eigene Antwort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antworten = ["Montag passt.", "Dienstag passt.", "Mittwoch passt.", "Donnerstag passt.", "Freitag passt."];
  const anrufe = antworten.map((antwort, nr) => ({ callId: `${CALL_ID}_${nr}`, conversationId: `${CONVERSATION_ID}_${nr}`, antwort }));
  const seedFuenf = seedState({ calls: anrufe.map(({ callId, conversationId }) => laufenderAnruf(callId, conversationId)) });
  const srv = await starteHermesAufTestdatenbank({ env: ENV, seed: seedFuenf });
  try {
    await uhrAnhalten(srv);
    const gestellt = anrufe.map((anruf) => ({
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
  } finally {
    await srv.stop();
  }
});
