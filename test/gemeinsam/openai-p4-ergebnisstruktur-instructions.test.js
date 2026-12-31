import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { NOT_PLACED } from "../../src/begriffe/failure-reason.ts";
import { MCP_TEXTS } from "../../src/i18n/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  seedState,
  seedCall,
  mcpPost,
  toolCall,
  readToolResult,
  TOOLS_WITH_OUTPUT_SCHEMA,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

function toolResultText(result) {
  return (result?.content || []).map((block) => block.text).join("\n");
}

function captureToolsWithConfig(ctx) {
  const registrations = new Map();
  const fakeServer = {
    registerTool(name, config, handler) {
      registrations.set(name, { config, handler });
    },
    registerResource() {},
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return registrations;
}

const HTTP_OK = 200;

async function withMock({ body = null, status = HTTP_OK } = {}, run) {
  const server = http.createServer((req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body == null ? "" : JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = url;
  try {
    await run();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await new Promise((resolve) => server.close(resolve));
  }
}

const SUCCESS_BODY_OF = new Map([
  [
    "place_call",
    {
      preview: { status: "awaiting_confirmation", to: "+491511234567", objective: "Termin vereinbaren" },
      confirmed: true,
      callId: "call_success_place",
    },
  ],
  ["await_call_event", { event: "none", eventId: null, questions: [] }],
  ["answer_consult", { merged_facts: 1 }],
  [
    "get_call_status",
    { status: "in_progress", transcript: [], startedAt: new Date().toISOString() },
  ],
  [
    "get_call_result",
    { status: "completed", transcript: [], summary: "Alles erledigt.", result: { reached: "person", counterpartyAnswer: null, nextSteps: [] } },
  ],
  ["get_agent_number", { agent: { number: "+491511234567" } }],
  ["list_calls", { calls: [] }],
  ["check_inbox", { entries: [], remaining: 0 }],
  ["get_agent_status", { agent: {}, usage: {}, settings: {}, ...STATUSFELDER }],
  ["send_feedback", { received: true, reply_by_email: false }],
]);

const ARGS_OF = new Map([
  ["place_call", { to: "+491511234567", objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", confirmation_code: "ABC123" }],
  ["await_call_event", { call_id: "call_1" }],
  ["answer_consult", { call_id: "call_1", event_id: "evt_1", status: "final", answers: ["ok"] }],
  ["get_call_status", { call_id: "call_1", language: "en" }],
  ["get_call_result", { call_id: "call_1", language: "en" }],
  ["get_agent_number", { language: "en" }],
  ["list_calls", { language: "en" }],
  ["check_inbox", { include_seen: false }],
  ["get_agent_status", { language: "en" }],
  ["send_feedback", { feedback: "Mehr Sprachen bitte.", language: "en" }],
]);

const ERROR_MOCK_OVERRIDE_OF = new Map([
  ["await_call_event", { body: { error: "boom" }, status: 500 }],
  ["answer_consult", { body: { error: "boom" }, status: 500 }],
]);

test("P4 (T-19/T-20 Regel): jedes Werkzeug mit outputSchema liefert in jedem Rueckgabepfad structuredContent ODER isError", async () => {
  const registrations = captureToolsWithConfig({
    identity: null,
    scopedTenant: null,
    consultAllowed: true,
    language: null,
  });
  const withSchema = new Map(
    [...registrations].filter(([, { config }]) => config.outputSchema),
  );
  assert.equal(
    withSchema.size,
    TOOLS_WITH_OUTPUT_SCHEMA,
    "die Pruefmenge entsteht aus der gelieferten Registrierung, nicht aus einer Namensliste",
  );

  for (const [name, { handler }] of withSchema) {
    assert.ok(
      ARGS_OF.has(name) && SUCCESS_BODY_OF.has(name),
      `Szenario-Tabelle hat keinen Eintrag fuer ${name} - ein neues Schema-Werkzeug muss hier ergaenzt werden`,
    );

    await withMock({ body: SUCCESS_BODY_OF.get(name) }, async () => {
      const result = await handler(ARGS_OF.get(name));
      assert.notEqual(result.isError, true, `${name}: Erfolgslauf darf kein isError sein`);
      assert.ok(
        Object.hasOwn(result, "structuredContent"),
        `${name}: Erfolgslauf traegt structuredContent`,
      );
    });

    const errorMock = ERROR_MOCK_OVERRIDE_OF.get(name) || { body: null };
    await withMock(errorMock, async () => {
      const result = await handler(ARGS_OF.get(name));
      assert.equal(result.isError, true, `${name}: Fehlerlauf muss isError liefern`);
    });
  }

  const getTranscript = withSchema.get("get_call_result").handler;
  await withMock({ body: { status: "active", transcript: [] } }, async () => {
    const result = await getTranscript({ call_id: "call_1", language: "en" });
    assert.equal(result.isError, true, "get_call_result bei laufendem Anruf bleibt isError");
  });
});

const OHNE_SCHEMA = [
  { name: "cancel_call", args: { call_id: "call_1" }, body: { status: "cancel_requested" }, imText: /cancel_requested/ },
  { name: "list_action_items", args: {}, body: { actionItems: [] }, imText: /\S/ },
];

for (const { name, args, body, imText } of OHNE_SCHEMA) {
  test(`${name} hat kein Ausgabeschema und antwortet deshalb nur mit Text, ohne structuredContent`, async () => {
    const { config, handler } = captureToolsWithConfig({ identity: null }).get(name);
    assert.equal(config.outputSchema, undefined, `${name}: kein outputSchema`);
    await withMock({ body }, async () => {
      const result = await handler(args);
      assert.notEqual(result.isError, true, `${name}: der Aufruf gelingt`);
      assert.match(toolResultText(result), imText, `${name}: das Ergebnis steht im Text`);
      assert.equal(result.structuredContent, undefined, `${name}: kein structuredContent`);
    });
  });
}

const TOOLS_LIST_BODY = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const LAUFEND = "call_active1";
const NICHT_PLATZIERT = "call_notplaced1";
const BEENDET = "call_completed1";

const ANRUFE = [
  seedCall({ id: LAUFEND }),
  seedCall({
    id: NICHT_PLATZIERT,
    status: "failed",
    failureReason: `${NOT_PLACED}:invite-403-D51`,
    endedAt: new Date().toISOString(),
  }),
  seedCall({
    id: BEENDET,
    status: "completed",
    transcript: [{ role: "agent", text: "Termin vereinbart." }],
    summary: "Termin vereinbart.",
    result: {
      reached: "person",
      counterpartyAnswer: { kind: "agreed", text: "Termin am Dienstag vereinbart." },
      nextSteps: [{ who: "customer", what: "Kalender eintragen", until: null }],
    },
  }),
];

describe("get_call_result ueber /mcp", () => {
  let srv;
  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      seed: seedState({ calls: ANRUFE, tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }] }),
    });
  });
  after(() => srv?.stop());

  const frage = async (body) => readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, body));
  const ergebnisVon = (callId, language) => frage(toolCall("get_call_result", { call_id: callId, language }));

  test("ein laufender Anruf ist ein Fehlerergebnis mit dem englischen Hinweis, auch bei Sprache de", async () => {
    const result = await ergebnisVon(LAUFEND, "de");
    assert.equal(result.isError, true, "laufender Anruf ist ein Fehlerergebnis im MCP-Sinn");
    assert.equal(toolResultText(result), MCP_TEXTS.en.callStillRunning);
  });

  test("ein nicht platzierter Anruf ist ein gueltiges Ergebnis und nennt den Fehlschlag ohne Anbieter-Detail", async () => {
    const result = await ergebnisVon(NICHT_PLATZIERT, "de");
    assert.notEqual(result.isError, true, "ein nicht platzierter Anruf ist kein Fehlerergebnis");
    assert.equal(result.structuredContent.result_summary, null, "ein nicht platzierter Anruf traegt keinen Fehlschlagsatz in result_summary");
    assert.equal(result.structuredContent.failure_reason, NOT_PLACED, "get_call_result liefert das Kennwort des Fehlschlags");
    assert.match(toolResultText(result), new RegExp(`"failure_reason":"${NOT_PLACED}"`), "der Text an das Modell nennt das Kennwort des Fehlschlags");
    assert.doesNotMatch(toolResultText(result), /invite-403-D51/);
  });

  test("ein beendeter Anruf liefert genau die Felder, die das Werkzeug ankuendigt", async () => {
    const { tools } = await frage(TOOLS_LIST_BODY);
    const angekuendigt = Object.keys(tools.find((tool) => tool.name === "get_call_result").outputSchema.properties);
    const result = await ergebnisVon(BEENDET, "en");
    assert.notEqual(result.isError, true, "get_call_result liefert kein Fehlerergebnis");
    assert.deepEqual(Object.keys(result.structuredContent).sort(), angekuendigt.sort());
  });

  test("ein Werkzeugname, den Hermes nicht anbietet, liefert einen Fehler und keine Daten", async () => {
    const result = await frage(toolCall("get_transcript", { call_id: BEENDET }));
    assert.ok(result === undefined || result.isError === true, "Fehler erwartet");
    assert.equal(result?.structuredContent, undefined, "kein structuredContent");
  });
});
