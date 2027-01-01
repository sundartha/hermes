import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { registerTools } from "../../src/mcp/mcp-tools.ts";
import { uiRendererFor } from "../../src/ui/registry.ts";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const WIDGET_AGENT_STATUS = "agent-status";
const WIDGET_MY_NUMBER = "my-number";
const WIDGET_CALLS = "calls";
const WIDGET_CALL = "call";
const UI_MIME = "text/html;profile=mcp-app";
const RENDERER = uiRendererFor({ enabled: true });

const RESOURCE_URI_CALL = RENDERER.resourceUri(WIDGET_CALL);

const PLACE_CALL_ARGS = {
  to: "+4917212345678",
  objective: "Testanruf",
  opening_sentence: "Es geht um Folgendes: Testanruf.",
  language: "de",
};
const PLACE_CALL_MOCK = {
  preview: { status: "awaiting_confirmation", to: PLACE_CALL_ARGS.to, objective: PLACE_CALL_ARGS.objective },
  confirmed: true,
  callId: "call_1",
  minutenfaktor: 1,
  hoechstminuten: 30,
};

const CAPABLE_CAPS = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [UI_MIME] } },
};
const capableHost = () => ({ enabled: true, capabilities: CAPABLE_CAPS });

const STATUS_LINE_META_KEYS = ["openai/toolInvocation/invoking", "openai/toolInvocation/invoked"];
const ohneWidgetMeta = (config) =>
  isDeepStrictEqual(Object.keys(config._meta ?? {}).sort(), [...STATUS_LINE_META_KEYS].sort());

function captureUi(ctx) {
  const tools = new Map();
  const resources = [];
  const fakeServer = {
    registerTool(name, config, handler) {
      tools.set(name, { config, handler });
    },
    registerResource(...registration) {
      const [name, uri, config, readCallback] = registration;
      resources.push({ name, uri, config, readCallback });
    },
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return { tools, resources };
}

const RICH_CALL = {
  status: "active",
  answeredAt: "2026-06-26T10:00:00.000Z",
  startedAt: "2026-06-26T09:59:50.000Z",
  transcript: [
    { role: "agent", text: "Guten Tag, hier ist Hermes.", at: "2026-06-26T10:00:01.000Z" },
    { role: "callee", text: "Hallo, worum geht es?", at: "2026-06-26T10:00:05.000Z" },
  ],
  email: "secret@example.com",
  apiKey: "sk_live_LEAK",
  tenantId: "tenant-XYZ",
  audioUrl: "https://example.com/recording.wav",
};

const HTTP_OK = 200;

async function resourceText(resource) {
  const { contents } = await resource.readCallback();
  return contents[0].text;
}

function readResourceText(resources, uri) {
  return resourceText(resources.find((resource) => resource.uri === uri));
}

async function startGatewayMock(body) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

async function withGateway(body, fn) {
  return withGatewayCapture(body, () => fn());
}

async function withGatewayCapture(body, fn) {
  const mock = await startGatewayMock(body);
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    return await fn(mock);
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
}

const callStatusOutput = z.object({
  call_id: z.string(),
  status: z.string(),
  duration_s: z.number(),
  last_transcript_lines: z.array(z.object({ role: z.string(), text: z.string() })),
  failure_reason: z.string().nullable(),
});

const contextReceivedOutput = z.object({
  active: z.boolean(),
  summary: z.boolean(),
  key_facts_count: z.number(),
  recipient_relationship: z.boolean(),
  desired_outcome: z.boolean(),
});
const callOutput = z.object({
  ...callStatusOutput.shape,
  result_summary: z.string().nullable(),
  context_received: contextReceivedOutput,
});

test("T-P1-UI-AC1: Stufe 0 additiv - Textblock (3 Felder) + schema-validiertes structuredContent", async () => {
  await withGateway(RICH_CALL, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { config, handler } = tools.get("get_call_status");
    assert.ok(config.outputSchema, "outputSchema am config deklariert");
    const result = await handler({ call_id: "call_1", language: "en" });

    assert.equal(result.content[0].type, "text", "Textblock bleibt erhalten");
    const textObj = JSON.parse(result.content[0].text);
    assert.deepEqual(
      Object.keys(textObj).sort(),
      ["duration_s", "last_transcript_lines", "status"],
      "Textblock unveraendert: genau die heutige 3-Feld-Sicht",
    );

    assert.ok(result.structuredContent, "structuredContent vorhanden");
    assert.deepEqual(Object.keys(result.structuredContent).sort(), [
      "answered_at",
      "call_id",
      "duration_s",
      "failure_reason",
      "last_transcript_lines",
      "objective",
      "server_time",
      "started_at",
      "status",
      "to",
    ]);
    assert.equal(result.structuredContent.call_id, "call_1");
    assert.equal(result.structuredContent.status, "in_progress");
    assert.equal(result.structuredContent.failure_reason, null, "aktiver Call: failure_reason null");
    assert.doesNotThrow(
      () => callStatusOutput.parse(result.structuredContent),
      "structuredContent validiert gegen outputSchema",
    );
  });
});

test("T-CDF1-UI: Fehlergrund (Spec c) - failure_reason erscheint, PII bleibt gestrippt", async () => {
  const FAILED_CALL = {
    status: "failed",
    startedAt: "2026-06-26T09:59:50.000Z",
    endedAt: "2026-06-26T10:00:20.000Z",
    failureReason: "failed:603",
    transcript: [],
    email: "secret@example.com",
    apiKey: "sk_live_LEAK",
    tenantId: "tenant-XYZ",
    audioUrl: "https://example.com/recording.wav",
  };
  await withGateway(FAILED_CALL, async () => {
    assert.equal(FAILED_CALL.failureReason, "failed:603", "Upstream traegt das volle Token");
    const { tools } = captureUi({ uiHost: capableHost() });
    const { handler } = tools.get("get_call_status");
    const result = await handler({ call_id: "call_1", language: "en" });

    assert.equal(result.structuredContent.failure_reason, "failed", "Grund exponiert, gekuerzt");
    assert.doesNotThrow(() => callStatusOutput.parse(result.structuredContent));

    const serialized = JSON.stringify(result);
    for (const leak of ["secret@example.com", "sk_live_LEAK", "tenant-XYZ", "recording.wav"]) {
      assert.ok(!serialized.includes(leak), `kein Leck von ${leak} im Tool-Result`);
    }
  });
});

test("T-P1-UI-AC3: place_call Stufe-0-only bei Master-Schalter aus / kein hostHint (stdio); get_call_status bleibt ueberall ohne _meta", async () => {
  const cases = {
    "stdio (uiHost=null)": null,
    "Master-Schalter aus trotz Capability": { enabled: false, capabilities: CAPABLE_CAPS },
  };
  await withGateway(PLACE_CALL_MOCK, async () => {
    for (const [label, uiHost] of Object.entries(cases)) {
      const { tools, resources } = captureUi(uiHost === null ? undefined : { uiHost });
      const { config, handler } = tools.get("place_call");
      assert.equal(resources.filter((resource) => resource.uri === RESOURCE_URI_CALL).length, 0, `${label}: keine call-Resource`);
      assert.ok(ohneWidgetMeta(config), `${label}: place_call kein Widget-_meta`);

      const result = await handler(PLACE_CALL_ARGS);
      assert.equal(result.content[0].type, "text", `${label}: Text-Fallback bleibt nutzbar (AC8)`);
      assert.deepEqual(
        JSON.parse(result.content[0].text),
        { call_id: "call_1", status: "dialing", plan_minutes_per_call_minute: 1, max_call_minutes: 30 },
        `${label}: Text-Block byte-identisch zum Bestand`,
      );
      assert.ok(result.structuredContent, `${label}: structuredContent bleibt (Byte-Invariante 6.4)`);
      assert.equal(result.structuredContent.call_id, "call_1");
      assert.equal(result.structuredContent.status, "dialing");

      assert.ok(
        ohneWidgetMeta(tools.get("get_call_status").config),
        `${label}: get_call_status bleibt ohne Widget-_meta`,
      );
    }
  });
});

const RICH_TRANSCRIPT = {
  status: "completed",
  summary: "Termin Donnerstag 14:30 bei Salon Bella gebucht.",
  result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
  transcript: [
    { role: "agent", text: "Guten Tag, ich rufe im Auftrag von Antonio an.", at: "2026-06-26T10:00:01.000Z" },
    { role: "callee", text: "Donnerstag 14:30 koennen wir machen.", at: "2026-06-26T10:00:05.000Z" },
  ],
  email: "secret@example.com",
  apiKey: "sk_live_LEAK",
  tenantId: "tenant-XYZ",
  audioUrl: "https://example.com/recording.wav",
};

const transcriptOutput = z.object({
  call_id: z.string(),
  result_summary: z.string(),
  reached: z.enum(["person", "mailbox", "nobody"]).nullable(),
  counterparty_answer: z.object({ kind: z.enum(["agreed", "declined"]), text: z.string() }).strict().nullable(),
  next_steps: z.array(z.object({ who: z.string().nullable(), what: z.string(), until: z.string().nullable() })),
  no_next_steps: z.boolean(),
});

test("T-P2-UI-AC1: Stufe 0 additiv - Textblock (Ergebnis) + schema-validiertes structuredContent", async () => {
  await withGateway(RICH_TRANSCRIPT, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { config, handler } = tools.get("get_call_result");
    assert.ok(config.outputSchema, "outputSchema am config deklariert");
    const result = await handler({ call_id: "call_1", language: "en" });

    assert.equal(result.content[0].type, "text", "Textblock bleibt erhalten");
    const textObj = JSON.parse(result.content[0].text);
    assert.deepEqual(
      Object.keys(textObj).sort(),
      [
        "counterparty_answer",
        "failure_reason",
        "next_steps",
        "no_next_steps",
        "reached",
        "result_pending",
        "result_summary",
      ],
      "Textblock: Zusammenfassung und Ergebnis-Karte ohne call_id (kein Roh-Transkript)",
    );

    assert.ok(result.structuredContent, "structuredContent vorhanden");
    assert.deepEqual(Object.keys(result.structuredContent).sort(), [
      "call_id",
      "counterparty_answer",
      "failure_reason",
      "next_steps",
      "no_next_steps",
      "objective",
      "reached",
      "result_pending",
      "result_summary",
      "to",
    ]);
    assert.equal(result.structuredContent.call_id, "call_1");
    assert.doesNotThrow(
      () => transcriptOutput.parse(result.structuredContent),
      "structuredContent validiert gegen outputSchema",
    );
  });
});

test("T-P2-UI-AC4: Whitelist (DSGVO) - Roh-Transkript NIE in structuredContent/Text (get_call_result)", async () => {
  await withGateway(RICH_TRANSCRIPT, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { handler } = tools.get("get_call_result");
    const result = await handler({ call_id: "call_1", language: "en" });

    const modelVisible = JSON.stringify({ content: result.content, structuredContent: result.structuredContent });
    for (const line of ["Donnerstag 14:30 koennen wir machen.", "ich rufe im Auftrag von Antonio an"]) {
      assert.ok(!modelVisible.includes(line), `keine Transkriptzeile "${line}" in content oder structuredContent`);
    }
    const serialized = JSON.stringify(result);
    for (const leak of [
      "callee",
      "secret@example.com",
      "sk_live_LEAK",
      "tenant-XYZ",
      "recording.wav",
    ]) {
      assert.ok(!serialized.includes(leak), `kein Leck von "${leak}" im Tool-Result`);
    }
    assert.deepEqual(Object.keys(result.structuredContent).sort(), [
      "call_id",
      "counterparty_answer",
      "failure_reason",
      "next_steps",
      "no_next_steps",
      "objective",
      "reached",
      "result_pending",
      "result_summary",
      "to",
    ]);
  });
});

test("T-P2-UI-AC5: Fehlerpfad - degradierte Antwort -> isError, text-only, auch bei faehigem Host", async () => {
  await withGateway({ status: "completed" }, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { handler } = tools.get("get_call_result");
    const result = await handler({ call_id: "call_1", language: "en" });
    assert.ok(result.isError, "degradierte Antwort -> isError");
    assert.ok(!result.structuredContent, "Fehlerpfad ohne structuredContent");
    const txt = result.content.map((content) => content.text).join("\n");
    assert.doesNotMatch(txt, /Cannot read|undefined|TypeError/i, "generischer, provider-freier Text");
  });
});

const P3_WIDGETS = [
  {
    tool: "place_call",
    widgetId: WIDGET_CALL,
    body: { ...PLACE_CALL_MOCK, email: "secret@example.com", apiKey: "sk_live_LEAK", tenantId: "tenant-XYZ" },
    args: PLACE_CALL_ARGS,
  },
];

test("T-P3-AC4: Whitelist - place_call (mcp-nativer Host), kein PII-Leck aus dem Gateway-Body", async () => {
  const leaks = {
    place_call: ["secret@example.com", "sk_live_LEAK", "tenant-XYZ"],
  };
  for (const { tool, body, args } of P3_WIDGETS) {
    await withGateway(body, async () => {
      const capable = captureUi({ uiHost: capableHost() });
      const result = await capable.tools.get(tool).handler(args);
      const serialized = JSON.stringify(result);
      for (const leak of leaks[tool]) {
        assert.ok(!serialized.includes(leak), `${tool}: kein Leck von "${leak}" im Tool-Result`);
      }
    });
  }
});

const RICH_STATE = {
  agent: {
    number: "+18643028341",
    owner: "Antonio",
    voiceEngine: "budget",
    model: "claude-haiku",
    secretAgentField: "agent-LEAK",
  },
  usage: {
    calls: 3,
    planUsagePercent: 40,
    internalCounter: 999,
  },
  settings: {
    allowCalendar: true,
    allowBooking: false,
    allowSummaries: true,
    allowPersonalData: false,
    allowBankData: false,
    secretSetting: "settings-LEAK",
  },
  ...STATUSFELDER,
  email: "secret@example.com",
  apiKey: "sk_live_LEAK",
  tenantId: "tenant-XYZ",
  calls: [{ id: "c1", from: "+49170000000" }],
};
const RESOURCE_URI_AGENT = RENDERER.resourceUri(WIDGET_AGENT_STATUS);
const AGENT_KEYS = [
  "calls",
  "callsThisMonth",
  "number",
  "numberStatusText",
  "owner",
  "permissions",
  "planUsagePercent",
  "portalUrl",
  "statusLine",
];
const agentStatusOutput = z.object({
  number: z.string().nullable(),
  owner: z.string().nullable(),
  calls: z.number(),
  callsThisMonth: z.number(),
  planUsagePercent: z.number().nullable(),
  permissions: z.string(),
  statusLine: z.string(),
  portalUrl: z.string(),
  numberStatusText: z.string(),
});

async function agentenstatusAufDeutsch() {
  return withGateway(RICH_STATE, () => captureUi({ uiHost: capableHost() }).tools.get("get_agent_status").handler({ language: "de" }));
}

test("T-W3-AC1: Die Statuskarte bekommt Nummer, Besitzer, Anrufzahl, 40 % Verbrauch und die Berechtigungen als deutschen Satz", async () => {
  const { structuredContent } = await agentenstatusAufDeutsch();
  assert.deepEqual(structuredContent, {
    number: "+18643028341",
    owner: "Antonio",
    calls: 3,
    callsThisMonth: 0,
    planUsagePercent: 40,
    permissions: "Darf Zusammenfassungen weitergeben",
    statusLine: STATUSFELDER.statusLine,
    portalUrl: STATUSFELDER.portalUrl,
    numberStatusText: "",
  });
});

test("Der Agentenstatus nennt weder das Sprachmodell noch die Stimme, nicht im Text und nicht in den Daten", async () => {
  const antwort = JSON.stringify(await agentenstatusAufDeutsch());
  for (const intern of ["claude-haiku", "budget", "model", "voiceEngine"]) {
    assert.ok(!antwort.includes(intern), `${intern} steht in der Antwort: ${antwort}`);
  }
});

const RICH_STATE_NO_PLAN = {
  ...RICH_STATE,
  usage: { ...RICH_STATE.usage, planUsagePercent: null },
};

test("T-W3-AC1b: planUsagePercent=null (kein Kontingent hinterlegt) - Text-Fallback + nullable-Schema-Zweig", async () => {
  await withGateway(RICH_STATE_NO_PLAN, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { handler } = tools.get("get_agent_status");
    const result = await handler({ language: "en" });

    const txt = result.content[0].text;
    assert.match(
      txt,
      /Monthly usage: no plan quota on file/,
      "Fail-closed-Wortlaut statt einer erfundenen 0 %",
    );

    assert.equal(result.structuredContent.planUsagePercent, null, "structuredContent traegt null durch");
    assert.doesNotThrow(
      () => agentStatusOutput.parse(result.structuredContent),
      "nullable-Schema-Zweig (planUsagePercent) validiert bei echtem null",
    );
  });
});

test("T-W3-AC4: Whitelist - keine fremden/PII-Felder in structuredContent/Text/Resource", async () => {
  await withGateway(RICH_STATE, async () => {
    const { tools, resources } = captureUi({ uiHost: capableHost() });
    const { handler } = tools.get("get_agent_status");
    const result = await handler({ language: "en" });

    const serialized = JSON.stringify(result);
    for (const leak of [
      "secret@example.com",
      "sk_live_LEAK",
      "tenant-XYZ",
      "agent-LEAK",
      "settings-LEAK",
      "c1",
    ]) {
      assert.ok(!serialized.includes(leak), `kein Leck von ${leak} im Tool-Result`);
    }
    assert.deepEqual(Object.keys(result.structuredContent).sort(), AGENT_KEYS);

    const agentRes = resources.find((resource) => resource.uri === RESOURCE_URI_AGENT);
    const html = await resourceText(agentRes);
    for (const leak of ["secret@example.com", "sk_live_LEAK", "tenant-XYZ", "agent-LEAK", "settings-LEAK"]) {
      assert.ok(!html.includes(leak), `Resource-HTML statisch, kein ${leak}`);
    }
  });
});

const RICH_STATE_BATCH = {
  agent: {
    number: "+18643028341",
    secretAgentField: "agent-LEAK",
  },
  calls: [
    {
      id: "c1",
      direction: "outbound",
      to: "+4917212345678",
      from: "+18643028341",
      status: "completed",
      startedAt: "2026-06-26T09:59:50.000Z",
      answeredAt: "2026-06-26T10:00:00.000Z",
      endedAt: "2026-06-26T10:05:00.000Z",
      summary: "Termin Donnerstag 14:30 gebucht.",
      result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
      transcript: [{ role: "agent", text: "Guten Tag, hier ist Hermes." }],
      tenantId: "tenant-XYZ",
      audioUrl: "https://example.com/rec.wav",
      apiKey: "sk_live_LEAK",
    },
    {
      id: "c2",
      direction: "inbound",
      from: "+49170000000",
      to: "+18643028341",
      status: "active",
      startedAt: "2026-06-26T11:00:00.000Z",
    },
  ],
  calendar: [
    {
      title: "Zahnarzt",
      start: "2026-06-28T09:00:00.000Z",
      end: "2026-06-28T09:30:00.000Z",
      location: "Geheim",
      attendees: ["secret@example.com"],
      notes: "calendar-LEAK",
    },
  ],
  email: "secret@example.com",
  apiKey: "sk_live_LEAK",
  tenantId: "tenant-XYZ",
};
const RICH_BATCH_CALL_COUNT = 2;
const BATCH_LEAKS = [
  "agent-LEAK",
  "sk_live_LEAK",
  "tenant-XYZ",
  "secret@example.com",
  "rec.wav",
  "Guten Tag",
  "calendar-LEAK",
  "Geheim",
];
const RESOURCE_URI_MY = RENDERER.resourceUri(WIDGET_MY_NUMBER);
const RESOURCE_URI_CALLS = RENDERER.resourceUri(WIDGET_CALLS);
const myNumberOutput = z.object({ number: z.string().nullable(), numberStatusText: z.string() });
const callsOutput = z.object({
  calls: z.array(
    z.object({
      id: z.string(),
      direction: z.string(),
      counterparty: z.string().nullable(),
      status: z.string(),
      startedAt: z.string(),
      result_summary: z.string().nullable(),
      result_pending: z.boolean(),
      reached: z.string().nullable(),
      counterparty_answer: z.object({ kind: z.string(), text: z.string() }).nullable(),
      next_steps: z.array(z.object({ who: z.string().nullable(), what: z.string(), until: z.string().nullable() })),
      no_next_steps: z.boolean(),
    }),
  ),
});
const CALL_ENTRY_KEYS = [
  "counterparty", "counterparty_answer", "direction", "id", "next_steps", "no_next_steps", "reached", "result_pending", "result_summary", "startedAt", "status",
];

test("T-Wb-MY-AC1: Stufe 0 - Backward-Compat-Text {number} + schema-validiertes structuredContent", async () => {
  await withGateway(RICH_STATE_BATCH, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { config, handler } = tools.get("get_agent_number");
    assert.ok(config.outputSchema, "outputSchema am config deklariert");
    const result = await handler({ language: "en" });

    assert.equal(result.content[0].type, "text", "Textblock bleibt erhalten");
    assert.deepEqual(
      JSON.parse(result.content[0].text),
      { number: "+18643028341", numberStatusText: "" },
      "Text traegt Nummer und Statussatz wie structuredContent",
    );
    assert.deepEqual(Object.keys(result.structuredContent).sort(), ["number", "numberStatusText"]);
    assert.equal(result.structuredContent.number, "+18643028341");
    assert.doesNotThrow(() => myNumberOutput.parse(result.structuredContent));
  });
});

test("T-Wb-MY-AC4: Whitelist - NUR { number }, kein agent-LEAK/PII", async () => {
  await withGateway(RICH_STATE_BATCH, async () => {
    const { tools, resources } = captureUi({ uiHost: capableHost() });
    const result = await tools.get("get_agent_number").handler({ language: "en" });
    const serialized = JSON.stringify(result);
    for (const leak of BATCH_LEAKS) assert.ok(!serialized.includes(leak), `kein Leck von ${leak}`);
    assert.deepEqual(Object.keys(result.structuredContent).sort(), ["number", "numberStatusText"]);

    const html = await readResourceText(resources, RESOURCE_URI_MY);
    for (const leak of BATCH_LEAKS) assert.ok(!html.includes(leak), `Resource-HTML statisch, kein ${leak}`);
  });
});

test("T-Wb-CALLS-AC1: Stufe 0 - Backward-Compat-Text + structuredContent { calls:[...] } schema-valid", async () => {
  await withGateway(RICH_STATE_BATCH, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { config, handler } = tools.get("list_calls");
    assert.ok(config.outputSchema, "outputSchema am config deklariert");
    const result = await handler({ language: "en" });

    const txt = result.content[0].text;
    assert.match(txt, /\[c1\] -> \+4917212345678 \| completed \|/, "outbound-Zeile byte-identisch");
    assert.match(txt, /\[c2\] <- \+49170000000 \| dialing \|/, "inbound-Zeile (dialing via mapStatus)");
    assert.ok(txt.includes("Termin Donnerstag 14:30 gebucht."), "Summary im Text");

    const listedCalls = result.structuredContent.calls;
    assert.equal(listedCalls.length, RICH_BATCH_CALL_COUNT);
    for (const listed of listedCalls) assert.deepEqual(Object.keys(listed).sort(), CALL_ENTRY_KEYS, `${listed.id}: Felder des Eintrags`);
    assert.equal(listedCalls[0].result_summary, "Termin Donnerstag 14:30 gebucht.");
    assert.equal(listedCalls[1].result_summary, null, "ein laufender Anruf hat noch keine Zusammenfassung");
    assert.equal(listedCalls[0].counterparty, "+4917212345678", "outbound -> to");
    assert.equal(listedCalls[1].counterparty, "+49170000000", "inbound -> from");
    assert.equal(listedCalls[1].status, "dialing", "mapStatus: active ohne answeredAt");
    assert.equal(listedCalls[0].startedAt, "2026-06-26T09:59:50.000Z", "startedAt als ISO-Zeit");
    assert.doesNotThrow(() => callsOutput.parse(result.structuredContent));
  });
});

test("T-Wb-CALLS-AC1b: leere Liste -> 'No calls yet.' + structuredContent { calls:[] }", async () => {
  await withGateway({ calls: [] }, async () => {
    const { tools } = captureUi({ uiHost: capableHost(), language: "de" });
    const result = await tools.get("list_calls").handler({ language: "de" });
    assert.ok(!result.isError, "leere Liste ist kein Fehler");
    assert.equal(result.content[0].text, "No calls yet.", "der Leertext an die KI ist auch bei deutscher Sitzung englisch");
    assert.deepEqual(result.structuredContent, { calls: [] }, "leere Liste schema-konform");
  });
});

test("T-Wb-CALLS-AC4: Whitelist - nur pickCall-Felder, kein Roh-Transkript/PII/Secret", async () => {
  await withGateway(RICH_STATE_BATCH, async () => {
    const { tools, resources } = captureUi({ uiHost: capableHost() });
    const result = await tools.get("list_calls").handler({ language: "en" });
    const serialized = JSON.stringify(result);
    for (const leak of BATCH_LEAKS) assert.ok(!serialized.includes(leak), `kein Leck von ${leak}`);
    for (const entry of result.structuredContent.calls) {
      const keys = Object.keys(entry).sort();
      assert.ok(
        keys.every((k) => CALL_ENTRY_KEYS.includes(k)),
        `Eintrag-Keys nur Whitelist: ${keys}`,
      );
    }
    const html = await readResourceText(resources, RESOURCE_URI_CALLS);
    for (const leak of BATCH_LEAKS) assert.ok(!html.includes(leak), `Resource-HTML statisch, kein ${leak}`);
  });
});

test("T-W2-place-shape: place_call laeuft jetzt ueber registerTool, traegt _meta + volles structuredContent (W0-Baseline invertiert)", async () => {
  await withGateway(PLACE_CALL_MOCK, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { config, handler } = tools.get("place_call");
    assert.ok(config, "place_call laeuft jetzt ueber registerTool (config-Objekt vorhanden, W0 kannte config===null)");
    assert.equal(config._meta.ui.resourceUri, RESOURCE_URI_CALL, "place_call: _meta zeigt auf die vereinte Karte");

    const result = await handler(PLACE_CALL_ARGS);
    assert.equal(result.content[0].type, "text", "Textblock bleibt erhalten (Fallback)");
    assert.ok(result.structuredContent, "structuredContent jetzt vorhanden (W0 kannte undefined)");
    assert.deepEqual(Object.keys(result.structuredContent).sort(), [
      "answered_at", "call_id", "context_received", "deduplicated", "duration_s", "failure_reason",
      "last_transcript_lines", "max_call_minutes", "objective", "plan_minutes_per_call_minute", "recipient_name", "result_summary", "server_time", "started_at", "status", "to",
    ]);
    assert.equal(result.structuredContent.call_id, "call_1");
    assert.equal(result.structuredContent.status, "dialing");
    assert.equal(result.structuredContent.duration_s, 0);
    assert.deepEqual(result.structuredContent.last_transcript_lines, []);
    assert.equal(result.structuredContent.failure_reason, null);
    assert.equal(result.structuredContent.result_summary, null);
    assert.deepEqual(result.structuredContent.context_received, {
      active: false,
      summary: false,
      key_facts_count: 0,
      recipient_relationship: false,
      desired_outcome: false,
    });
    assert.doesNotThrow(
      () => callOutput.parse(result.structuredContent),
      "structuredContent validiert gegen outputSchema",
    );
  });
});

test("T-I10-context-received: place_call reicht das context_received-Meta der Gateway-Antwort 1:1 durch", async () => {
  const CONTEXT_RECEIVED = {
    active: true,
    summary: true,
    key_facts_count: 3,
    recipient_relationship: false,
    desired_outcome: true,
  };
  await withGateway({ ...PLACE_CALL_MOCK, context_received: CONTEXT_RECEIVED }, async () => {
    const { tools } = captureUi({ uiHost: capableHost() });
    const { handler } = tools.get("place_call");
    const result = await handler(PLACE_CALL_ARGS);
    assert.deepEqual(result.structuredContent.context_received, CONTEXT_RECEIVED);
    assert.doesNotThrow(() => callOutput.parse(result.structuredContent));
  });
});
