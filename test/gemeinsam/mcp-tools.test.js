import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerTools } from "../../src/mcp/mcp-tools.ts";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const HTTP_OK = 200;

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

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, close: () => new Promise((resolve) => server.close(resolve)) };
}

function sendJson(res, { body = null, status = HTTP_OK } = {}) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body == null ? "" : JSON.stringify(body));
}

async function startGatewayMock({ body = null, status = HTTP_OK } = {}) {
  const server = http.createServer((req, res) => sendJson(res, { body, status }));
  return listen(server);
}

function toolText(result) {
  return (result?.content || []).map((item) => item.text).join("\n");
}

test("T-P4-06: degradierte api-Antwort ({}) -> klare Tool-Fehlermeldung, kein .length-Crash", async () => {
  const mock = await startGatewayMock({ body: null });
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    const handlers = captureTools({ identity: null });

    let result;
    await assert.doesNotReject(async () => {
      result = await handlers.get("list_calls")({ language: "en" });
    }, "list_calls darf nicht mit TypeError crashen");
    assert.ok(result?.isError, "degradierte Antwort -> isError-Tool-Antwort");
    assert.doesNotMatch(
      toolText(result),
      /Cannot read|undefined|TypeError/i,
      "kein roher Deref-Fehler",
    );

    let statusResult;
    await assert.doesNotReject(async () => {
      statusResult = await handlers.get("get_agent_status")({ language: "en" });
    });
    assert.ok(statusResult?.isError, "get_agent_status auf {} -> isError");
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
});

test("S1-5a: list_action_items filtert erledigte aus + praefixt Termine mit '(Appointment) '", async () => {
  const actionItems = [
    { id: "a1", text: "Rueckruf", type: "todo", done: false },
    { id: "a2", text: "Zahnarzt", type: "appointment", done: false },
    { id: "a3", text: "Erledigt", type: "todo", done: true },
  ];
  const mock = await startGatewayMock({ body: { actionItems } });
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    const handlers = captureTools({ identity: null });
    const result = await handlers.get("list_action_items")();
    const text = toolText(result);
    assert.match(text, /^Rueckruf$/m);
    assert.match(text, /^\(Appointment\) Zahnarzt$/m, "das Termin-Praefix ist englisch");
    assert.doesNotMatch(text, /\[a1\]|\[a2\]|\[a3\]/, "keine Item-ID-Klammer mehr");
    assert.doesNotMatch(text, /Erledigt/);
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
});

const INCOMPLETE_ANSWER =
  "The phone agent returned an incomplete response. Please try again later.";
const CALL_ID = "call_1";
const PLACE_ARGS = { to: "+4917212345678", objective: "Ich moechte einen Termin vereinbaren.", opening_sentence: "Ich moechte einen Termin vereinbaren.", language: "de" };
const FINISHED_CALL = {
  status: "completed",
  startedAt: "2026-06-26T10:00:00.000Z",
  endedAt: "2026-06-26T10:01:05.000Z",
  transcript: [],
};
const AGENT_STATE = {
  agent: { number: "+4930123456", owner: "Max" },
  calls: [],
  actionItems: [],
  usage: { calls: 0 },
  settings: { allowSummaries: true, allowPersonalData: false, allowBankData: false },
  ...STATUSFELDER,
};
const FULL_GATEWAY = {
  "POST /api/calls": { callId: CALL_ID },
  [`GET /api/calls/${CALL_ID}/consult`]: { event: "done", eventId: null, questions: [] },
  [`POST /api/calls/${CALL_ID}/consult/answer`]: { merged_facts: 1 },
  [`GET /api/calls/${CALL_ID}`]: FINISHED_CALL,
  [`GET /api/calls/${CALL_ID}?language=en`]: FINISHED_CALL,
  [`POST /api/calls/${CALL_ID}/cancel`]: { ok: true },
  "GET /api/state": AGENT_STATE,
  "GET /api/state?language=en": AGENT_STATE,
  "GET /api/state?result_language=en": AGENT_STATE,
  "POST /api/inbox/poll": { entries: [], remaining: 0 },
  "POST /api/feedback": { received: true, reply_by_email: false },
};

async function withGatewayTable(table, run, status = HTTP_OK) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({
      route: `${req.method} ${req.url}`,
      identity: req.headers["x-internal-identity"] ?? null,
      tenant: req.headers["x-internal-tenant"] ?? null,
    });
    const key = `${req.method} ${req.url}`;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(key in table ? table[key] : {}));
  });
  const mock = await listen(server);
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    return await run(requests);
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
}

const CONSULT_ANSWER_ROUTE = `POST /api/calls/${CALL_ID}/consult/answer`;

function callTool(table, { tool, args, consultAllowed = false, status = HTTP_OK }) {
  return withGatewayTable(
    table,
    () => captureTools({ identity: null, consultAllowed }).get(tool)(args),
    status,
  );
}

function answerConsult(gatewayAnswer, answerArgs) {
  return callTool(
    { [CONSULT_ANSWER_ROUTE]: gatewayAnswer },
    {
      tool: "answer_consult",
      args: { call_id: CALL_ID, event_id: "e1", ...answerArgs },
      consultAllowed: true,
    },
  );
}

test("place_call: Gateway ohne callId -> unvollstaendige Antwort, kein Anruf ohne Kennung gemeldet", async () => {
  const result = await callTool(
    { "POST /api/calls": {} },
    { tool: "place_call", args: PLACE_ARGS },
  );
  assert.equal(result.isError, true);
  assert.equal(toolText(result), INCOMPLETE_ANSWER, "der Fehlertext ist englisch");
});

test("await_call_event: after_event_id geht kodiert als ?after= an die Rueckfrage-Abfrage", async () => {
  const consultRoute = `GET /api/calls/${CALL_ID}/consult?after=ev%201`;
  const noEvent = { event: "none", eventId: null, questions: [] };
  await withGatewayTable({ [consultRoute]: noEvent }, async (requests) => {
    const handlers = captureTools({ identity: null, consultAllowed: true });
    const result = await handlers.get("await_call_event")({
      call_id: CALL_ID,
      after_event_id: "ev 1",
    });
    assert.equal(result.structuredContent.event, "none");
    assert.deepEqual(
      requests.map((request) => request.route),
      [consultRoute],
    );
  });
});

test("answer_consult: Quittung 'working' ist eine Textantwort mit accepted und null Fakten", async () => {
  const result = await answerConsult({ merged_facts: 4 }, { status: "working" });
  assert.deepEqual(result.content, [
    { type: "text", text: "Consult acknowledged - the answer is expected next." },
  ]);
  assert.deepEqual(result.structuredContent, { accepted: true, merged_facts: 0 });
});

test("answer_consult: merged_facts ohne Zahl zaehlt als 0", async () => {
  const result = await answerConsult({ merged_facts: "3" }, { answers: ["Ja"] });
  assert.deepEqual(result.structuredContent, { accepted: true, merged_facts: 0 });
});

test("answer_consult: Gateway-Antwort null wird angenommen und zaehlt 0 Fakten", async () => {
  const result = await answerConsult(null, { answers: ["Ja"] });
  assert.notEqual(result.isError, true);
  assert.deepEqual(result.structuredContent, { accepted: true, merged_facts: 0 });
});

test("get_call_status: Anruf ohne Transkript -> unvollstaendige Antwort", async () => {
  const withoutTranscript = {
    status: FINISHED_CALL.status,
    startedAt: FINISHED_CALL.startedAt,
    endedAt: FINISHED_CALL.endedAt,
  };
  const result = await callTool(
    { [`GET /api/calls/${CALL_ID}`]: withoutTranscript },
    { tool: "get_call_status", args: { call_id: CALL_ID, language: "de" } },
  );
  assert.equal(result.isError, true);
  assert.equal(toolText(result), INCOMPLETE_ANSWER, "der Fehlertext ist englisch");
});

const EXPECTED_GATEWAY_ROUTES = [
  "POST /api/calls",
  `GET /api/calls/${CALL_ID}/consult`,
  `GET /api/calls/${CALL_ID}?language=en`,
  `POST /api/calls/${CALL_ID}/consult/answer`,
  `GET /api/calls/${CALL_ID}`,
  `GET /api/calls/${CALL_ID}?language=en`,
  `POST /api/calls/${CALL_ID}/cancel`,
  "GET /api/state?language=en",
  "GET /api/state?result_language=en",
  "POST /api/inbox/poll",
  "GET /api/state",
  "GET /api/state?language=en",
  "POST /api/feedback",
];

async function callAllTools(handlers) {
  const callArgs = { call_id: CALL_ID };
  return [
    await handlers.get("place_call")(PLACE_ARGS),
    await handlers.get("await_call_event")(callArgs),
    await handlers.get("answer_consult")({ ...callArgs, event_id: "e1", answers: ["Ja"] }),
    await handlers.get("get_call_status")({ ...callArgs, language: "en" }),
    await handlers.get("get_call_result")({ ...callArgs, language: "en" }),
    await handlers.get("cancel_call")(callArgs),
    await handlers.get("get_agent_number")({ language: "en" }),
    await handlers.get("list_calls")({ language: "en" }),
    await handlers.get("check_inbox")({}),
    await handlers.get("list_action_items")(),
    await handlers.get("get_agent_status")({ language: "en" }),
    await handlers.get("send_feedback")({ feedback: "Mehr Sprachen bitte.", language: "en" }),
  ];
}

function gatewayTrafficOfAllTools({ identity, scopedTenant }) {
  return withGatewayTable(FULL_GATEWAY, async (requests) => {
    const handlers = captureTools({ identity, scopedTenant, consultAllowed: true });
    const results = await callAllTools(handlers);
    return { errors: results.filter((result) => result.isError).map(toolText), requests };
  });
}

const expectedRequests = (identity, tenant) =>
  EXPECTED_GATEWAY_ROUTES.map((route) => ({ route, identity, tenant }));

test("[NIE2] jeder Gateway-Aufruf der zwölf Werkzeuge traegt Identitaet und Mandant des Aufrufs", async () => {
  const { errors, requests } = await gatewayTrafficOfAllTools({
    identity: "user-ident-7",
    scopedTenant: "tenant-42",
  });
  assert.deepEqual(errors, [], "jedes Werkzeug erreicht das Gateway erfolgreich");
  assert.deepEqual(requests, expectedRequests("user-ident-7", "tenant-42"));
});

test("[NIE2] nur gesetzter Mandant geht ohne Identitaet, aber mit X-Internal-Tenant an jeden Gateway-Aufruf", async () => {
  const { errors, requests } = await gatewayTrafficOfAllTools({
    identity: null,
    scopedTenant: "tenant-42",
  });
  assert.deepEqual(errors, [], "jedes Werkzeug erreicht das Gateway erfolgreich");
  assert.deepEqual(requests, expectedRequests(null, "tenant-42"));
});

async function gelisteteNamen({ consultAllowed }) {
  const mcpServer = new McpServer({ name: "hermes-namen", version: "0.0.0" });
  registerTools(mcpServer, mitTexterzeugung({ uiHost: { enabled: true }, consultAllowed }));
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "hermes-namen-client", version: "0.0.0" });
  await Promise.all([mcpServer.connect(serverSide), client.connect(clientSide)]);
  try {
    const { tools } = await client.listTools();
    const { resources } = await client.listResources();
    return {
      werkzeuge: tools.map((tool) => tool.name).sort(),
      karten: resources.map((resource) => resource.name).sort(),
    };
  } finally {
    await client.close();
    await mcpServer.close();
  }
}

const KARTEN = ["agent-status", "call", "calls", "my-number"];

test("[NIE1] Mit Rückfragen sieht ein Assistent zwölf Werkzeuge und vier Karten", async () => {
  assert.deepEqual(await gelisteteNamen({ consultAllowed: true }), {
    werkzeuge: [
      "answer_consult",
      "await_call_event",
      "cancel_call",
      "check_inbox",
      "get_agent_number",
      "get_agent_status",
      "get_call_result",
      "get_call_status",
      "list_action_items",
      "list_calls",
      "place_call",
      "send_feedback",
    ],
    karten: KARTEN,
  });
});

test("[NIE1] Ohne Rückfragen fehlen einem Assistenten nur await_call_event und answer_consult", async () => {
  assert.deepEqual(await gelisteteNamen({ consultAllowed: false }), {
    werkzeuge: [
      "cancel_call",
      "check_inbox",
      "get_agent_number",
      "get_agent_status",
      "get_call_result",
      "get_call_status",
      "list_action_items",
      "list_calls",
      "place_call",
      "send_feedback",
    ],
    karten: KARTEN,
  });
});

for (const { fall, status, antwort, text } of [
  {
    fall: "ist angekommen, eine Antwort per E-Mail ist möglich",
    status: 200,
    antwort: { received: true, reply_by_email: true },
    text: "The Hermes team has received the feedback. They may answer to the email address of the user's Hermes account.",
  },
  {
    fall: "ist angekommen, ohne E-Mail-Adresse ist keine Antwort möglich",
    status: 200,
    antwort: { received: true, reply_by_email: false },
    text: "The Hermes team has received the feedback. They cannot answer, because no email address was passed on.",
  },
  {
    fall: "ist über der Tagesgrenze",
    status: 429,
    antwort: { error: "rate_limited" },
    text: "Not sent: a lot of feedback has already arrived today. Please try again tomorrow.",
  },
  {
    fall: "trifft auf ein Hermes ohne Web-Login, das kein Feedback annimmt",
    status: 404,
    antwort: { error: "not_found" },
    text: "The phone agent is currently unavailable. Please try again later.",
  },
  {
    fall: "besteht nur aus Leerzeichen",
    status: 400,
    antwort: { error: "invalid_body" },
    text: "The request was rejected. Please check the input and try again.",
  },
  {
    fall: "ließ sich nicht speichern",
    status: 503,
    antwort: { error: "not_saved" },
    text: "The phone agent is currently unavailable. Please try again later.",
  },
]) {
  test(`Das Feedback ${fall}: Der Assistent liest, was er dem Kunden sagen soll`, async () => {
    const ergebnis = await callTool(
      { "POST /api/feedback": antwort },
      { tool: "send_feedback", args: { feedback: "Mehr Sprachen bitte.", language: "en" }, status },
    );
    assert.equal(toolText(ergebnis), text);
  });
}
