import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import {
  MCP_BASE_INSTRUCTIONS,
  MCP_CONSULT_INSTRUCTIONS,
  mcpServerOptions,
} from "../../src/mcp/mcp-server-info.js";
import { NOT_PLACED } from "../../src/begriffe/failure-reason.ts";
import { MCP_TEXTS } from "../../src/i18n/mcp-texts.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  seedState,
  seedCall,
  mcpPost,
  toolCall,
  readToolResult,
  TOOLS_WITH_OUTPUT_SCHEMA,
  stdioServerTransport,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const INITIALIZE_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "0.0.1" },
  },
};

function toolResultText(result) {
  return (result?.content || []).map((block) => block.text).join("\n");
}

test('P4 (T-19/T-20): get_call_result bei laufendem Anruf liefert isError + den englischen Satz, nicht "Output validation error"', async () => {
  const seed = seedState({
    calls: [seedCall({ id: "call_active1" })],
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
  });
  const srv = await starteHermesAufPglite({ seed });
  try {
    const res = await mcpPost(
      `${srv.localUrl}/mcp`,
      null,
      toolCall("get_call_result", { call_id: "call_active1", language: "de" }),
    );
    const result = await readToolResult(res);
    assert.equal(result.isError, true, "laufender Anruf ist ein Fehlerergebnis im MCP-Sinn");
    assert.equal(toolResultText(result), MCP_TEXTS.en.callStillRunning, "der Hinweis an die KI ist bei Sitzungssprache de englisch");
    assert.doesNotMatch(toolResultText(result), /Output validation error/);
  } finally {
    await srv.stop();
  }
});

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
    { status: "completed", transcript: [], summary: "Alles erledigt.", objectiveAchieved: true },
  ],
  ["get_agent_number", { agent: { number: "+491511234567" } }],
  ["list_calls", { calls: [] }],
  ["check_inbox", { entries: [], remaining: 0 }],
  ["get_agent_status", { agent: {}, usage: {}, settings: {}, ...STATUSFELDER }],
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

const INSTRUCTIONS_HEAD_CHARS = 512;

test("P4 (T-21 Konstanten): MCP_CONSULT_INSTRUCTIONS traegt den Geld-Satz in den ersten 512 Zeichen, nicht mehr die Werkzeug-Aufzaehlung", () => {
  assert.ok(
    MCP_CONSULT_INSTRUCTIONS.slice(0, INSTRUCTIONS_HEAD_CHARS).includes(NOT_PLACED),
    "der not-placed-Wiederhol-Riegel steht in den ersten 512 Zeichen",
  );
  assert.ok(
    !MCP_CONSULT_INSTRUCTIONS.includes("calendar, mail, files"),
    "die Aufzaehlung fremder Werkzeugklassen ist gestrichen (O-27)",
  );
  assert.ok(
    MCP_CONSULT_INSTRUCTIONS.includes("await_call_event"),
    "der Consult-Block bleibt Teil der Konstante",
  );
});

test("P4 (T-21): initialize ohne Consult-Freigabe traegt den Basis-Block, nicht undefined und nicht den Consult-Text", async () => {
  const srv = await starteHermesAufPglite({ seed: seedState({}) });
  try {
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, INITIALIZE_BODY);
    const result = await readToolResult(res);
    assert.equal(typeof result.instructions, "string");
    assert.ok(result.instructions.length > 0, "instructions ist nie mehr leer/undefined");
    assert.equal(
      result.instructions,
      MCP_BASE_INSTRUCTIONS,
      "ein Tenant ohne Consult-Freigabe bekommt den BASIS-Block, nicht den Consult-Text",
    );
    assert.ok(!result.instructions.includes("await_call_event"));
    assertSprachAnweisung(result.instructions, "initialize ueber /mcp");
  } finally {
    await srv.stop();
  }
});

const ERGEBNIS_IN_NUTZERSPRACHE = /passing on its result_summary text in the user's language/;
const FEHLERTEXTE_IN_NUTZERSPRACHE =
  /Error, denial and hint texts from Hermes are in English; pass them on to the user in the user's language\./;

function assertSprachAnweisung(instructions, label) {
  assert.match(instructions, ERGEBNIS_IN_NUTZERSPRACHE, `${label}: result_summary soll in der Sprache des Nutzers weitergegeben werden`);
  assert.match(instructions, FEHLERTEXTE_IN_NUTZERSPRACHE, `${label}: Fehlertexte sind englisch und gehen in der Sprache des Nutzers weiter`);
  assert.doesNotMatch(instructions, /as it is/, `${label}: result_summary wird nicht mehr unveraendert weitergegeben`);
}

test("Sprache: die Server-Anweisung verlangt Ergebnis und Fehlertexte in der Sprache des Nutzers, mit und ohne Consult-Kanal", () => {
  for (const consultLoop of [false, true]) {
    assertSprachAnweisung(mcpServerOptions({ uiEnabled: false, consultLoop }).instructions, `consultLoop=${consultLoop}`);
  }
});

test("P4 (T-21 stdio, DP-1): der echte stdio-Kindprozess traegt instructions im initialize-Handshake", async () => {
  const { transport, stderr } = stdioServerTransport();
  const client = new Client({ name: "hermes-p4-stdio-client", version: "0.0.0" });
  try {
    await client.connect(transport);
    const instructions = client.getInstructions();
    assert.equal(
      typeof instructions,
      "string",
      `stdio-initialize traegt instructions (stderr: ${stderr.text})`,
    );
    assert.ok(instructions.length > 0, `instructions ist nicht leer (stderr: ${stderr.text})`);
    assert.equal(
      instructions,
      MCP_BASE_INSTRUCTIONS,
      "stdio traegt den BASIS-Block, nicht den Consult-Text",
    );
    assert.ok(!instructions.includes("await_call_event"));
  } finally {
    await client.close();
  }
});

test("P4 (T-21/O-27 Wirkung): der ausgelieferte Consult-Text traegt die vier Wirkungen, nicht die Aufzaehlung", () => {
  const text = mcpServerOptions({ uiEnabled: false, consultLoop: true }).instructions;
  assert.match(text, /until it returns event="done"/);
  assert.match(text, /status="working"/);
  assert.match(text, /within seconds/);
  assert.match(text, /answer from your own tools and context first/);
  assert.match(text, /only ask the user when they are actually present/);
  assert.match(text, /never invent an answer/);
  assert.doesNotMatch(text, /calendar, mail, files/);
  assert.ok(text.includes(NOT_PLACED));
  assert.match(text, /Do NOT retry the call/);
});

test("P4 (Review-Runde 2, Befund 1): MCP_BASE_INSTRUCTIONS nennt get_call_result und schliesst status=failed nicht aus", () => {
  assert.match(
    MCP_BASE_INSTRUCTIONS,
    /call get_call_result/,
    "das Modell muss wissen, WELCHES Werkzeug result_summary traegt",
  );
  assert.match(
    MCP_BASE_INSTRUCTIONS,
    /failed call/,
    "der Basis-Block sagt ausdruecklich, dass get_call_result auch fuer einen fehlgeschlagenen Anruf gilt",
  );
});

test("P4 (Review-Runde 2, Befund 1): get_call_result-Beschreibung schliesst status=failed/cancelled NICHT mehr aus", () => {
  const registrations = captureToolsWithConfig({
    identity: null,
    scopedTenant: null,
    consultAllowed: false,
    language: null,
  });
  const description = registrations.get("get_call_result").config.description;
  assert.doesNotMatch(
    description,
    /only once get_call_status reports status=completed/,
    "die alte Formulierung war enger als der Handler (der lehnt nur status===active ab)",
  );
  assert.match(description, /failed/, "die Beschreibung nennt status=failed als gueltigen Fall");
});

test("P4 (Review-Runde 2, Befund 1): get_call_result liefert failure_reason fuer einen NICHT platzierten Anruf, auch ohne Consult-Kanal", async () => {
  const failureReason = `${NOT_PLACED}:invite-403-D51`;
  const seed = seedState({
    calls: [
      seedCall({
        id: "call_notplaced1",
        status: "failed",
        failureReason,
        endedAt: new Date().toISOString(),
      }),
    ],
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
  });
  const srv = await starteHermesAufPglite({ seed });
  try {
    const res = await mcpPost(
      `${srv.localUrl}/mcp`,
      null,
      toolCall("get_call_result", { call_id: "call_notplaced1", language: "de" }),
    );
    const result = await readToolResult(res);
    assert.notEqual(
      result.isError,
      true,
      "ein NICHT platzierter Anruf ist ein gueltiger get_call_result-Aufruf, kein Fehlerergebnis",
    );
    assert.equal(result.structuredContent.result_summary, null, "ein nicht platzierter Anruf traegt keinen Fehlschlagsatz in result_summary");
    assert.equal(result.structuredContent.failure_reason, NOT_PLACED, "get_call_result liefert das Kennwort des Fehlschlags");
    assert.match(toolResultText(result), new RegExp(`"failure_reason":"${NOT_PLACED}"`), "der Text an das Modell nennt das Kennwort des Fehlschlags");
    assert.doesNotMatch(toolResultText(result), /invite-403-D51/);
  } finally {
    await srv.stop();
  }
});
