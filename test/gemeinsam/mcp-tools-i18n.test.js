import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { startIdp, seedCall, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { halteDatenbankAn } from "./datenbank-stoerung.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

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

async function withGateway(body, fn) {
  const mock = await startGatewayMock({ body });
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

function toolText(result) {
  return (result?.content || []).map((item) => item.text).join("\n");
}

const EN_TENANT = "tenant-en-us";
const CALLS_FIXTURE = {
  calls: [{ id: "call_1", direction: "inbound", counterparty: "+491234", status: "completed", startedAt: "2026-07-01T09:00:00.000Z" }],
};
const APPOINTMENT_ITEM = { actionItems: [{ id: "ai_1", text: "Call back", type: "appointment", done: false }] };
const NO_ITEMS = { actionItems: [] };
const GERMAN_STAGE0_PROBES = [
  { label: "list_action_items-Praefix", tool: "list_action_items", body: APPOINTMENT_ITEM, german: /\(Termin\)/ },
  { label: "list_action_items-Leertext", tool: "list_action_items", body: NO_ITEMS, german: /Keine offenen Action Items/ },
];
const CAPABLE_UI_HOST = { enabled: true };

test("Die Aufgabenliste eines englischen Kunden enthält keinen deutschen Text", async () => {
  for (const probe of GERMAN_STAGE0_PROBES) {
    await withGateway(probe.body, async () => {
      const handlers = captureTools({ scopedTenant: EN_TENANT, language: "en", uiHost: CAPABLE_UI_HOST });
      assert.doesNotMatch(toolText(await handlers.get(probe.tool)()), probe.german, probe.label);
    });
  }
});

test("Der Text von list_calls ist mit und ohne Widget derselbe", async () => {
  await withGateway(CALLS_FIXTURE, async () => {
    const withoutHost = toolText(
      await captureTools({ scopedTenant: EN_TENANT, language: "en" }).get("list_calls")({ language: "en" }),
    );
    const withWidgetHost = toolText(
      await captureTools({ scopedTenant: EN_TENANT, language: "en", uiHost: CAPABLE_UI_HOST }).get("list_calls")({ language: "en" }),
    );
    assert.equal(
      withoutHost,
      withWidgetHost,
      "list_calls traegt ein Widget - sein Text haengt trotzdem nicht am Host",
    );
  });
});

const MCP_TENANT_DE = {
  id: "t_mcp_de", sub: "sub-mcp-de", country: "DE", e164: "+4915100000201",
  anruf: { id: "call_mcp_de", direction: "inbound", from: "+4915100000301", to: "+4915100000201", startedAt: "2026-07-01T09:00:00.000Z" },
};
const MCP_TENANT_EN = {
  id: "t_mcp_en", sub: "sub-mcp-en", country: "US", e164: "+12025550201",
  anruf: { id: "call_mcp_en", direction: "inbound", from: "+12025550301", to: "+12025550201", startedAt: "2026-07-02T10:00:00.000Z" },
};

function twoLanguageTenantSeed() {
  const state = {
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      { id: MCP_TENANT_DE.id, status: "active", idpSubject: MCP_TENANT_DE.sub, country: MCP_TENANT_DE.country },
      { id: MCP_TENANT_EN.id, status: "active", idpSubject: MCP_TENANT_EN.sub, country: MCP_TENANT_EN.country },
    ],
    numbers: [],
    calls: [MCP_TENANT_DE, MCP_TENANT_EN].map(({ id, anruf }) =>
      seedCall({ ...anruf, tenantId: id, status: "completed", answeredAt: anruf.startedAt, endedAt: anruf.startedAt, result: { reached: "person", counterpartyAnswer: null, nextSteps: [] } }),
    ),
  };
  state.numbers.push({
    id: "num_owner_mcp16",
    e164: "+4915199999998",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
  });
  for (const tenant of [MCP_TENANT_DE, MCP_TENANT_EN]) {
    state.numbers.push({
      id: `num_${tenant.id}`,
      e164: tenant.e164,
      tenantId: tenant.id,
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
    });
  }
  return state;
}

test("Fragen zwei Kunden gleichzeitig über /mcp nach ihren Anrufen, sieht jeder nur seinen eigenen, auf Englisch", { timeout: ZEITGRENZE_MS }, async (t) => {
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbank({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true" },
    seed: twoLanguageTenantSeed(),
  });
  try {
    const [tokenDe, tokenEn] = await Promise.all([
      idp.sign({ sub: MCP_TENANT_DE.sub }),
      idp.sign({ sub: MCP_TENANT_EN.sub }),
    ]);
    await srv.uhr.anhalten();
    const kundendatenLesen = await halteDatenbankAn(t, srv, { tabelle: "settings", bei: "lesen" });
    const antworten = Promise.all([
      mcpPost(`${srv.localUrl}/mcp`, tokenDe, toolCall("list_calls", { language: "de" })),
      mcpPost(`${srv.localUrl}/mcp`, tokenEn, toolCall("list_calls", { language: "de" })),
    ]);
    antworten.catch(() => {});
    await srv.warteBis(t, async () => (await kundendatenLesen.halte()) >= 2);
    await kundendatenLesen.beheben();
    const [resDe, resEn] = await antworten;
    assert.deepEqual(
      {
        deutscherKunde: (await readToolResult(resDe)).content[0].text,
        amerikanischerKunde: (await readToolResult(resEn)).content[0].text,
      },
      {
        deutscherKunde: "[call_mcp_de] <- +4915100000301 | completed | 2026-07-01T09:00:00.000Z | Reached: person | No next steps",
        amerikanischerKunde: "[call_mcp_en] <- +12025550301 | completed | 2026-07-02T10:00:00.000Z | Reached: person | No next steps",
      },
    );
  } finally {
    await srv.stop();
    await idp.close();
  }
});
