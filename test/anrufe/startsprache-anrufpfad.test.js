import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import express from "express";

import { planProfileFor } from "../../src/plans.ts";
import { mcpPost, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { INIT_WEBHOOK_TOKEN_MIN_LENGTH } from "../../src/elevenlabs/inbound-path-decision.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { disclosurePrefixFor, LOCALES } from "../../src/i18n/locales.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER, makeElevenLabsInitWebhookRoutes } from "../../src/routes/webhooks-elevenlabs-init.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { baueInitZustand, initBindungsKoerper } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const TENANT = "t_startsprache";
const SUB = "sub-startsprache";
const SENDER = "+4915110000092";
const PEER = "+4915112340092";
const ZIEL_OHNE_LANDESSPRACHE = "+819012345678";
const GESPEICHERT = "fr";
const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

const SPRACHE_SPEICHERN_SQL = Object.freeze([
  "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id",
  "UPDATE number SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id",
]);

function seed() {
  return {
    ...seedState({
      tenants: [
        { id: TENANT, idpSubject: SUB, status: "active", ownerName: "Kunde", kycLevel: "card", ...kontingentSaat() },
      ],
      profiles: { [TENANT]: planProfileFor("business") },
      numbers: [
        {
          id: `num_${TENANT}`,
          e164: SENDER,
          tenantId: TENANT,
          provider: "telnyx",
          status: "active",
          providerNumberId: null,
          providerAgentPhoneNumberId: "phnum_h2t1_1",
        },
      ],
    }),
    settings: { [TENANT]: {} },
  };
}

async function speichereSprache(srv) {
  for (const sql of SPRACHE_SPEICHERN_SQL) {
    const { rows } = await srv.sql(sql, [TENANT, GESPEICHERT]);
    if (rows.length !== 1) throw new Error(`${sql} speichert ${GESPEICHERT} fuer ${TENANT} nicht`);
  }
}

async function mitServer(lauf) {
  const idp = await startIdp();
  const gesaet = await starteHermesAufPglite({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true", ...VORSPANN_ENV, ...vorspannMandantenUmgebung([TENANT]) },
    seed: seed(),
  });
  await speichereSprache(gesaet);
  const srv = await gesaet.neustart();
  const toMcp = async (body) => readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: SUB }), body));
  try {
    await lauf({ srv, toMcp });
  } finally {
    await srv.stop();
    await idp.close();
  }
}

async function anrufStarten({ srv, toMcp }, { sprache, ziel = PEER } = {}) {
  const eingabe = { to: ziel, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren", sprache), ...(sprache === undefined ? {} : { language: sprache }) };
  const result = await toMcp(toolCall("place_call", eingabe));
  assert.notEqual(result.isError, true, JSON.stringify(result));
  return initInhaltAufPglite(srv, { callId: result.structuredContent.call_id });
}

test("SA-1: place_call ohne language wird abgelehnt, mit de startet er auf Deutsch, egal was fuer Mandant und Nummer gespeichert ist", async () => {
  await mitServer(async ({ srv, toMcp }) => {
    const abgelehnt = await toMcp(toolCall("place_call", { to: PEER, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") }));
    assert.equal(abgelehnt.isError, true, `place_call ohne language muss abgelehnt werden: ${JSON.stringify(abgelehnt)}`);
    assert.equal((await srv.leseSpeicher()).calls.length, 0, "ohne language wird kein Anruf angelegt");
    const inhalt = await anrufStarten({ srv, toMcp }, { sprache: "de" });
    assert.equal(inhalt.conversation_config_override.agent.language, "de");
    assert.match(inhalt.dynamic_variables.eroeffnung_gesagt, /KI-Assistent/);
  });
});

test("SA-3: mit language de und ohne Landessprache des Ziels sprechen Anbietersprache und Offenlegung Deutsch", async () => {
  await mitServer(async ({ srv, toMcp }) => {
    const inhalt = await anrufStarten({ srv, toMcp }, { sprache: "de", ziel: ZIEL_OHNE_LANDESSPRACHE });
    assert.equal(inhalt.conversation_config_override.agent.language, "de");
    assert.match(inhalt.dynamic_variables.eroeffnung_gesagt, /KI-Assistent/);
  });
});

test("SA-2: place_call mit language es startet in der Anbietersprache es", async () => {
  await mitServer(async ({ srv, toMcp }) => {
    const inhalt = await anrufStarten({ srv, toMcp }, { sprache: "es" });
    assert.equal(inhalt.conversation_config_override.agent.language, "es");
    const { calls } = await srv.leseSpeicher();
    assert.equal(calls.at(-1).language, "es");
    const eroeffnung = inhalt.dynamic_variables.eroeffnung_gesagt;
    assert.ok(eroeffnung.startsWith(disclosurePrefixFor("en")), JSON.stringify(eroeffnung));
    assert.doesNotMatch(eroeffnung, /KI-Assistent/);
    assert.ok(!eroeffnung.includes(disclosurePrefixFor("fr")), JSON.stringify(eroeffnung));
  });
});

const HTTP_OK = 200;
const INIT_TOKEN = "i".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH);
const AGENT_ID = "agent_startsprache_sa4";
const FAKE_START_MS = Date.parse("2026-11-28T08:52:00.000Z");
const OWNER_NAME = "Antonio Beispiel";

const eingehendConfig = {
  voice: {
    elevenLabsInbound: {
      enabled: true,
      tenantIds: [BOOTSTRAP_TENANT_ID],
      sipUser: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER,
      sipPassword: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD,
      initWebhookToken: INIT_TOKEN,
    },
    elevenLabsOutbound: { agentId: AGENT_ID },
  },
  telnyx: { telnyxElevenLabs: { voiceId: "" } },
};

test("SA-4: eingehender Anruf startet auf Englisch, egal was fuer Mandant, Einstellungen und Nummer gespeichert ist", async () => {
  const { call, store } = baueInitZustand();
  const state = store.load();
  state.tenants[0].ownerName = OWNER_NAME;
  state.settings = { ...state.settings, [state.tenants[0].id]: { language: GESPEICHERT } };
  state.numbers[0].language = GESPEICHERT;
  call.language = undefined;
  const app = express();
  app.use(express.json());
  app.use(makeElevenLabsInitWebhookRoutes({ store, config: eingehendConfig, bridges: { clearDeadlines: () => {} }, now: () => FAKE_START_MS }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
      body: JSON.stringify(initBindungsKoerper({ bindung: call.streamToken, agentId: AGENT_ID, conversationId: "conv_sa4" })),
    });
    assert.equal(res.status, HTTP_OK);
    const agent = JSON.parse(await res.text()).conversation_config_override.agent;
    assert.equal(agent.language, "en", "eingehender Anruf ohne Sprache startet auf Englisch");
    assert.equal(agent.first_message, LOCALES.en.inboundEroeffnung(OWNER_NAME), "englische Eroeffnung");
    assert.notEqual(agent.first_message, LOCALES[GESPEICHERT].inboundEroeffnung(OWNER_NAME));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
