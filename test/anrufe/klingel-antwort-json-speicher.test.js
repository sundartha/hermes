import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, seedCall, seedState, startServer } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { KLINGEL_WERKZEUG_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const ANRUF = "call_7658_json_speicher";
const GESPRAECH = `conv_${ANRUF}`;
const KLINGEL_FRAGE = "Welche konkreten Nachrichten soll ich vorlesen?";
const FRAGE_DES_AGENTEN = "Welche Nachrichten soll ich vorlesen?";
const SPAETE_KLINGEL_ANTWORT = "Spaete Klingel-Antwort";
const ANRUF_DAUER_S = 600;
const KLINGEL_RUECKFRAGE_GESTELLT = "2026-01-01T09:58:00.000Z";
const BINDUNG = "2026-01-01T10:00:00.000Z";
const KLINGEL_RUECKFRAGE_BEANTWORTET = "2026-01-01T10:00:30.000Z";

const RUECKFRAGE_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "false",
  ELEVENLABS_TOOL_TOKEN: KLINGEL_WERKZEUG_TOKEN,
  CONSULT_WAIT_MS: "300",
  CONSULT_OPEN_MS: "60000",
  EL_CONSULT_DELIVERY_MS: "3000",
  EL_CONSULT_ACK_MS: "3000",
  EL_CONSULT_ANSWER_MS: "3000",
});

const saat = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
    calls: [
      seedCall({
        id: ANRUF,
        maxDurationS: ANRUF_DAUER_S,
        answeredAt: null,
        elevenlabsConversationId: GESPRAECH,
        elBoundAt: BINDUNG,
        context: { key_facts: [SPAETE_KLINGEL_ANTWORT] },
        consults: [
          {
            id: "c0",
            seq: 0,
            questions: [KLINGEL_FRAGE],
            status: "answered",
            askedAt: KLINGEL_RUECKFRAGE_GESTELLT,
            answeredAt: KLINGEL_RUECKFRAGE_BEANTWORTET,
            answeredFacts: 1,
            answeredFactsFrom: 0,
          },
        ],
      }),
    ],
  });

async function abruf(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${CONSULT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [TOOL_TOKEN_HEADER]: KLINGEL_WERKZEUG_TOKEN },
    body: JSON.stringify({ conversation_id: GESPRAECH, question: FRAGE_DES_AGENTEN }),
  });
  const text = await antwort.text();
  return { status: antwort.status, text, body: text ? JSON.parse(text) : null };
}

function rueckfragenIm(srv) {
  const { calls } = srv.readStore();
  return calls.find((anruf) => anruf.id === ANRUF)?.consults ?? [];
}

test("JSON-Speicher: die spaete Klingel-Antwort wird dauerhaft als zugestellt vermerkt und kommt nach einem Neustart nicht noch einmal", async (t) => {
  const ersterServer = await startServer({ env: RUECKFRAGE_ENV, seed: saat(), ownerNumber: TELNYX_TEST_OWNER_NUMBER });
  t.after(() => ersterServer.stop());

  const erster = await abruf(ersterServer);
  assert.equal(erster.status, HTTP_OK, `der erste Abruf liefert die spaete Klingel-Antwort (${erster.text})`);
  assert.equal(erster.body.status, "answered", erster.text);
  assert.equal(erster.body.answer, SPAETE_KLINGEL_ANTWORT, erster.text);
  assert.ok(rueckfragenIm(ersterServer)[0]?.deliveredAt, "die Zustellung steht in store.json");
  await ersterServer.stop();

  const zweiterServer = await startServer({ env: RUECKFRAGE_ENV, dataDir: ersterServer.dataDir });
  t.after(() => zweiterServer.stop());
  const zweiter = await abruf(zweiterServer);
  assert.equal(zweiter.status, HTTP_NOT_FOUND, `nach dem Neustart kommt die Klingel-Antwort nicht noch einmal (${zweiter.text})`);
  assert.deepEqual(zweiter.body, { error: "kein_laufender_anruf" });
  assert.equal(rueckfragenIm(zweiterServer).length, 1, "es entsteht keine neue Rueckfrage");
});
