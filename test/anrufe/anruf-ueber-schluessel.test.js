import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import express from "express";

process.env.CONSULT_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.IN_CALL_CONSULT_ENABLED = "true";

const { config } = await import("../../src/config.ts");
const { KOSTENPROFIL } = await import("../../src/begriffe/kostenarten.ts");
const { EL_CALL_BINDING_SIP_HEADER } = await import("../../src/elevenlabs/inbound-sip-uri.ts");
const { makeElevenLabsWebhookRoutes } = await import("../../src/anrufe/routen/webhooks-elevenlabs.ts");
const { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } = await import("../../src/begriffe/anrufe.ts");
const { makeElevenLabsInitWebhookRoutes } = await import("../../src/anrufe/routen/webhooks-elevenlabs-init.ts");
const { SCHLUESSELSUCHE_FREMDES_BINDUNGS_TOKEN, SCHLUESSELSUCHE_WERKZEUG_TOKEN } = await import(
  "../gemeinsam/erfundene-geheimnisse.js"
);
const { abrufMitFrist } = await import("../gemeinsam/antwortfrist.mjs");
const { EL_INBOUND_ACCESS_BOOT_ENV } = await import("../helpers.js");
const { legeMandantAn, makePgStore, makePgTestStore } = await import("../pg-helpers.js");

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const AGENT_ID = "agent_schluesselsuche";
const ABSENDER = "+4930555000417";
const ZIEL = "+4915112349417";
const KONVERSATION = "conv_schluesselsuche_gebunden";
const UNBEKANNTE_KONVERSATION = "conv_schluesselsuche_unbekannt";
const BEENDETE_KONVERSATION = "conv_schluesselsuche_beendet";
const NEUE_KONVERSATION = "conv_schluesselsuche_neu";
const ANDERE_KONVERSATION = "conv_schluesselsuche_andere";
const NULLZEICHEN = "\u0000";
const ABGEHOBEN = "2026-01-01T09:00:00.000Z";
const BEENDET = "2026-01-01T09:05:00.000Z";

config.voice.elevenLabsToolToken = SCHLUESSELSUCHE_WERKZEUG_TOKEN;
config.voice.elevenLabsInbound.initWebhookToken = INIT_TOKEN;
config.voice.elevenLabsOutbound.agentId = AGENT_ID;

const ANRUF_KUNDE = "t_schluesselsuche";

const { store: verwalter, runner, db } = await makePgTestStore();
await legeMandantAn(verwalter, ANRUF_KUNDE);

async function neueInstanz() {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

const anleger = await neueInstanz();

async function legeAnrufAn(ueber) {
  const call = anleger.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: ANRUF_KUNDE, provider: "telnyx" });
  Object.assign(call, ueber);
  await anleger.persistCall(call.id);
  return call;
}

const wartenderElAnruf = () => ({
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  answeredAt: ABGEHOBEN,
  elevenlabsConversationId: null,
});

const gebundenerAnruf = () => ({ elevenlabsConversationId: KONVERSATION });

async function gebundeneKonversation({ id }) {
  const { rows } = await db.query("SELECT elevenlabs_conversation_id AS konversation FROM call WHERE id = $1", [id]);
  return rows[0].konversation;
}

async function mitServer(router, lauf) {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = http.createServer(app);
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  try {
    return await lauf(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

function initRouter(store) {
  return makeElevenLabsInitWebhookRoutes({
    store,
    config,
    bridges: { clearDeadlines: () => {} },
    outboundInitInhalt: (call) => ({ marke: call.id }),
    vorspannText: () => "",
  });
}

function werkzeugRouter(store, gefragt) {
  const freigegeben = Object.assign(Object.create(store), {
    resolveProfile: () => ({ allowConsult: true }),
  });
  return makeElevenLabsWebhookRoutes({
    store: freigegeben,
    config,
    onConsultRaised: async (anfrage) => {
      gefragt.push(anfrage.callId);
      return { kind: "answered", facts: ["Ja, passt."] };
    },
    auditFor: () => () => {},
  });
}

const initRuf = (url, sipHeaders, konversation = NEUE_KONVERSATION) =>
  abrufMitFrist(`${url}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({ agent_id: AGENT_ID, conversation_id: konversation, called_number: ABSENDER, sip_headers: sipHeaders }),
  });

const initMitToken = (url, token, konversation) => initRuf(url, { [EL_CALL_BINDING_SIP_HEADER]: token }, konversation);

const consultRuf = (url, konversation = KONVERSATION) =>
  abrufMitFrist(`${url}/webhooks/elevenlabs/consult`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hermes-tool-token": SCHLUESSELSUCHE_WERKZEUG_TOKEN },
    body: JSON.stringify({ conversation_id: konversation, question: "Passt Donnerstag?" }),
  });

test("Init-Webhook: richtiges Token bindet genau den wartenden Anruf, falsches, leeres, fehlendes Token, ein Token mit Nullzeichen, beendeter und schon gebundener Anruf ergeben 404", async () => {
  const anderer = await legeAnrufAn(wartenderElAnruf());
  const wartend = await legeAnrufAn(wartenderElAnruf());
  const beendet = await legeAnrufAn({ ...wartenderElAnruf(), status: "completed", endedAt: BEENDET });
  const store = await neueInstanz();
  await mitServer(initRouter(store), async (url) => {
    const richtig = await initMitToken(url, wartend.streamToken);
    assert.equal(richtig.status, HTTP_OK);
    assert.equal((await richtig.json()).marke, wartend.id);
    const abgelehnt = {
      falsch: await initMitToken(url, SCHLUESSELSUCHE_FREMDES_BINDUNGS_TOKEN),
      leer: await initMitToken(url, ""),
      fehlend: await initRuf(url, {}),
      mitNullzeichen: await initMitToken(url, `${wartend.streamToken}${NULLZEICHEN}`),
      beendet: await initMitToken(url, beendet.streamToken),
      schonGebunden: await initMitToken(url, wartend.streamToken, ANDERE_KONVERSATION),
    };
    for (const [fall, antwort] of Object.entries(abgelehnt)) assert.equal(antwort.status, HTTP_NOT_FOUND, fall);
  });
  await store.schreibvorgaengeAbwarten();
  assert.deepEqual(
    { wartend: await gebundeneKonversation(wartend), anderer: await gebundeneKonversation(anderer), beendet: await gebundeneKonversation(beendet) },
    { wartend: NEUE_KONVERSATION, anderer: null, beendet: null },
  );
});

test("Consult-Webhook: eine Rueckfrage zu unbekannter oder leerer Kennung, zu einer Kennung mit Nullzeichen oder zu einem beendeten Anruf ergibt 404 kein_laufender_anruf", async () => {
  await legeAnrufAn(gebundenerAnruf());
  await legeAnrufAn({ status: "completed", endedAt: BEENDET, elevenlabsConversationId: BEENDETE_KONVERSATION });
  const store = await neueInstanz();
  const gefragt = [];
  await mitServer(werkzeugRouter(store, gefragt), async (url) => {
    const abgelehnt = {
      unbekannt: await consultRuf(url, UNBEKANNTE_KONVERSATION),
      leer: await consultRuf(url, ""),
      mitNullzeichen: await consultRuf(url, `${KONVERSATION}${NULLZEICHEN}`),
      beendet: await consultRuf(url, BEENDETE_KONVERSATION),
    };
    for (const [fall, antwort] of Object.entries(abgelehnt)) {
      assert.equal(antwort.status, HTTP_NOT_FOUND, fall);
      assert.equal((await antwort.json()).error, "kein_laufender_anruf", fall);
    }
  });
  assert.deepEqual(gefragt, []);
});
