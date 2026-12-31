import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";

const GRENZE = { timeout: 120_000 };
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "iel-b6-werkzeug-geheim";
const SPAWN_MAX_DAUER_S = 600;

const INBOUND_CALL_ID = "call_b6_inbound";
const INBOUND_CONV_ID = "conv_b6_inbound";
const OUTBOUND_CALL_ID = "call_b6_outbound";
const OUTBOUND_CONV_ID = "conv_b6_outbound";
const QUESTION = "Darf ich den Termin zusagen?";

const WERKZEUG_ENV = Object.freeze({
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  EXA_API_KEY: "exa-test-key",
});

const OUTBOUND_TENANT_TOKEN = mandantenTokenFuer({ geheimnis: TOOL_TOKEN, mandant: BOOTSTRAP_TENANT_ID });

function werkzeugSeed() {
  const jetzt = new Date().toISOString();
  const aktiv = { status: "active", maxDurationS: SPAWN_MAX_DAUER_S, answeredAt: jetzt, startedAt: jetzt };
  return seedState({
    settings: { allowSummaries: false },
    calls: [
      seedCall({
        ...aktiv,
        id: INBOUND_CALL_ID,
        direction: "inbound",
        provider: "telnyx",
        costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
        elevenlabsConversationId: INBOUND_CONV_ID,
        elBoundAt: jetzt,
      }),
      seedCall({ ...aktiv, id: OUTBOUND_CALL_ID, elevenlabsConversationId: OUTBOUND_CONV_ID }),
    ],
    profiles: { [BOOTSTRAP_TENANT_ID]: { allowConsult: true, maxCallsPerHour: null } },
  });
}

const starteHermes = ({ nachweisPflicht }) =>
  starteHermesAufTestdatenbank({
    env: { ...WERKZEUG_ENV, ELEVENLABS_TENANT_TOKEN_REQUIRED: String(nachweisPflicht) },
    seed: werkzeugSeed(),
  });

let srv;

before(async () => {
  srv = await starteHermes({ nachweisPflicht: false });
}, GRENZE);

after(() => srv?.stop(), GRENZE);

async function werkzeugAufruf(pfad, body, hermes = srv) {
  const antwort = await abrufMitFrist(`${hermes.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify(body),
  });
  return { status: antwort.status, body: await antwort.json() };
}

test("Ein eingehender Anruf darf den Kunden nichts zurückfragen, ein ausgehender schon", GRENZE, async () => {
  const eingehend = await werkzeugAufruf(CONSULT_PATH, { conversation_id: INBOUND_CONV_ID, question: QUESTION, tenant_token: "" });
  assert.equal(eingehend.status, HTTP_NOT_FOUND);
  const { calls } = await srv.leseSpeicher();
  assert.deepEqual(calls.find(({ id }) => id === INBOUND_CALL_ID).consults ?? [], [], "am Anruf entsteht keine Rückfrage");

  const ausgehend = await werkzeugAufruf(CONSULT_PATH, { conversation_id: OUTBOUND_CONV_ID, tenant_token: OUTBOUND_TENANT_TOKEN });
  assert.deepEqual(ausgehend, { status: HTTP_BAD_REQUEST, body: { error: "keine_frage" } }, "ausgehend fehlt nur noch die Frage");
});

test("Nachschlagen darf Hermes im eingehenden wie im ausgehenden Anruf, ohne Suchtext antwortet es mit keine_anfrage", GRENZE, async () => {
  const ohneSuchtext = { status: HTTP_BAD_REQUEST, body: { error: "keine_anfrage" } };
  assert.deepEqual(await werkzeugAufruf(LOOKUP_PATH, { conversation_id: INBOUND_CONV_ID, tenant_token: "" }), ohneSuchtext, "eingehend");
  assert.deepEqual(await werkzeugAufruf(LOOKUP_PATH, { conversation_id: OUTBOUND_CONV_ID, tenant_token: OUTBOUND_TENANT_TOKEN }), ohneSuchtext, "ausgehend");
});

test("Ist der Nachweis des Kunden Pflicht, wird eine Rückfrage ohne ihn abgewiesen und erreicht den Kunden nicht", GRENZE, async (t) => {
  const streng = await starteHermes({ nachweisPflicht: true });
  t.after(() => streng.stop());

  const ohneNachweis = await werkzeugAufruf(CONSULT_PATH, { conversation_id: OUTBOUND_CONV_ID, question: QUESTION, tenant_token: "" }, streng);
  assert.deepEqual(ohneNachweis, { status: HTTP_NOT_FOUND, body: { error: "kein_laufender_anruf" } });
  const { calls } = await streng.leseSpeicher();
  assert.deepEqual(calls.find(({ id }) => id === OUTBOUND_CALL_ID).consults ?? [], [], "am Anruf entsteht keine Rückfrage");

  const mitNachweis = await werkzeugAufruf(CONSULT_PATH, { conversation_id: OUTBOUND_CONV_ID, tenant_token: OUTBOUND_TENANT_TOKEN }, streng);
  assert.deepEqual(mitNachweis, { status: HTTP_BAD_REQUEST, body: { error: "keine_frage" } }, "mit Nachweis fehlt nur noch die Frage");
});
