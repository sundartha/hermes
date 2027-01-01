import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerTools } from "../../src/mcp/mcp-tools.ts";
import { NOT_PLACED } from "../../src/begriffe/failure-reason.ts";
import { CAP_FAILURE_REASON, BUDGET_FAILURE_REASON } from "../../src/anrufe/eingang.ts";
import { FAILURE_REASON_TEXTS } from "../../src/i18n/eingang.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  seedState,
  seedCall,
  mcpPost,
  toolCall,
  readToolResult,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const CALL_ID = "call_p5b";
const HTTP_OK = 200;
const HINWEIS_WERKZEUG_BERECHTIGUNG =
  "Note: live questions during the call only reach this chat if the connector's tool " +
  "permission is granted.";

function captureTools(ctx) {
  const handlers = new Map();
  const fakeServer = {
    registerTool(name, _config, handler) {
      handlers.set(name, handler);
    },
    registerResource() {},
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return handlers;
}

async function startGatewayMock({ consultBody, callBody }) {
  const server = http.createServer((req, res) => {
    const body = req.url.includes("/consult") ? consultBody : callBody;
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function withGateway({ consultBody = null, callBody }, fn) {
  const mock = await startGatewayMock({ consultBody, callBody });
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
}

const DONE_CONSULT = { event: "done", eventId: null, questions: [] };

function finishedCall(overrides = {}) {
  return {
    status: "failed",
    startedAt: "2026-09-01T10:00:00.000Z",
    endedAt: "2026-09-01T10:00:20.000Z",
    transcript: [],
    summary: null,
    objectiveAchieved: "unclear",
    failureReason: null,
    result: null,
    ...overrides,
  };
}

async function getCallStatusFailureReason(failureReason) {
  return withGateway({ callBody: finishedCall({ failureReason }) }, async () => {
    const handlers = captureTools({ identity: null, scopedTenant: "tenant_p5b", language: "de" });
    const result = await handlers.get("get_call_status")({ call_id: CALL_ID, language: "de" });
    return result.structuredContent.failure_reason;
  });
}

test("P5b (O-13 Teil 2, Fall A): get_call_status UND await_call_event liefern nur noch das Basis-Token, result_summary ist leer", async () => {
  const rohesToken = `${NOT_PLACED}:invite-403-D51`;
  const callBody = finishedCall({ failureReason: rohesToken });
  assert.equal(callBody.failureReason, rohesToken, "Mock traegt das volle Diagnose-Token");

  await withGateway({ consultBody: DONE_CONSULT, callBody }, async () => {
    const handlers = captureTools({
      identity: null,
      scopedTenant: "tenant_p5b",
      consultAllowed: true,
      language: "de",
    });

    const statusResult = await handlers.get("get_call_status")({ call_id: CALL_ID, language: "de" });
    assert.equal(statusResult.structuredContent.failure_reason, NOT_PLACED);

    const eventResult = await handlers.get("await_call_event")({
      call_id: CALL_ID,
      after_event_id: undefined,
    });
    assert.equal(eventResult.structuredContent.failure_reason, NOT_PLACED);
    const textBlock = eventResult.content[0].text;
    assert.ok(!textBlock.includes("invite-403"), "Textblock traegt das SIP-Detail nicht");
    assert.ok(!textBlock.includes("D51"), "Textblock traegt den Carrier-Code nicht");

    assert.equal(eventResult.structuredContent.result_summary, null, "das Ende eines gescheiterten Anrufs traegt keinen Satz, nur das Kennwort");
    assert.equal(eventResult.structuredContent.result_pending, false);
    assert.ok(!textBlock.includes(FAILURE_REASON_TEXTS.de.phrases[NOT_PLACED]), "kein Fehlschlagsatz im Textblock");
  });
});

test("P5b (O-13 Teil 2, Fall E): detailfreie Token reisen unveraendert durch - die Kuerzung nimmt nichts weg, was kein Detail ist", async () => {
  const tabelle = ["no-answer", "busy", "canceled", CAP_FAILURE_REASON, BUDGET_FAILURE_REASON, null];
  for (const token of tabelle) {
    const emitted = await getCallStatusFailureReason(token);
    assert.equal(emitted, token, `Token ${JSON.stringify(token)} bleibt unveraendert`);
  }
});

test("P5b (O-13 Teil 2, Fall B, HTTP): der echte Serverprozess kuerzt failure_reason im Tool-Output, /api/calls/:id traegt das volle Token weiter", async () => {
  const rohesToken = `${NOT_PLACED}:start-403`;
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({
      calls: [
        seedCall({
          id: CALL_ID,
          status: "failed",
          tenantId: BOOTSTRAP_TENANT_ID,
          transcript: [],
          failureReason: rohesToken,
        }),
      ],
    }),
  });
  try {
    const apiRes = await abrufMitFrist(`${srv.localUrl}/api/calls/${CALL_ID}`);
    const apiBody = await apiRes.json();
    assert.equal(apiBody.failureReason, rohesToken, "/api/calls/:id traegt das volle Token weiter");

    const toolRes = await mcpPost(
      `${srv.localUrl}/mcp`,
      null,
      toolCall("get_call_status", { call_id: CALL_ID, language: "en" }),
    );
    const toolResult = await readToolResult(toolRes);
    assert.notEqual(toolResult.isError, true, "Erfolgslauf ist kein Fehler");
    assert.equal(toolResult.structuredContent.failure_reason, NOT_PLACED);
  } finally {
    await srv.stop();
  }
});

async function placeCallText({ consultAllowed, language }) {
  return withGateway({ callBody: { preview: {}, confirmed: true, callId: "call_hint" } }, async () => {
    const handlers = captureTools({
      identity: null,
      scopedTenant: "tenant_p5b",
      consultAllowed,
      language,
    });
    const result = await handlers.get("place_call")({
      to: "+4915112345678",
      objective: "Test",
      opening_sentence: satzAusAuftrag("Test", language),
      language,
    });
    return result.content[0].text;
  });
}

test("P5b (O-27 Teil 2, Fall F): der Hinweis haengt weiterhin an jedem place_call-Ergebnis mit Consult, in JEDER unterstuetzten Sprache englisch", async () => {
  const hint = HINWEIS_WERKZEUG_BERECHTIGUNG;
  for (const language of SUPPORTED_LANGUAGES) {
    const withConsult = await placeCallText({ consultAllowed: true, language });
    assert.ok(withConsult.includes(hint), `Sprache ${language}: englischer Hinweis vorhanden mit Consult`);
    const withoutConsult = await placeCallText({ consultAllowed: false, language });
    assert.ok(
      !withoutConsult.includes(hint),
      `Sprache ${language}: kein Hinweis ohne Consult-Faehigkeit`,
    );
  }
});

