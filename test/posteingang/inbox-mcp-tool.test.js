import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { MCP_TEXTS } from "../../src/i18n/eingang.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { seedState, seedCall, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;

function captureTools(ctx) {
  const handlers = new Map();
  const fakeServer = {
    tool(...args) {
      const [name, , , handler] = args;
      handlers.set(name, handler);
    },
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

async function startGatewayMock({ body = null, status = HTTP_OK, captured = null } = {}) {
  const server = http.createServer((req, res) => {
    if (!captured) return sendJson(res, { body, status });
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      captured.push(raw ? JSON.parse(raw) : null);
      sendJson(res, { body, status });
    });
  });
  return listen(server);
}

async function withGateway(opts, fn) {
  const mock = await startGatewayMock(opts);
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
  return (result?.content || []).map((line) => line.text).join("\n");
}

const CALLER = "+4915112345678";
const OWNER_DID = "+15005550006";

function qualifiedCall(overrides = {}) {
  return seedCall({
    id: "call_inbox_p3",
    direction: "inbound",
    from: CALLER,
    to: OWNER_DID,
    status: "completed",
    startedAt: "2026-08-21T09:05:00.000Z",
    summary: "Testanliegen",
    result: {
      nextSteps: [{ who: "customer", what: "Termin eintragen", until: null }],
      reached: "person",
      counterpartyAnswer: { kind: "agreed", text: "Meldet sich bis Montag" },
    },
    inboxEntryAt: "2026-08-21T10:00:00.000Z",
    inboxSeenAt: null,
    ...overrides,
  });
}

const GESAGT = "Bitte rufen Sie zurueck.";

test("INBOX-P3 (c): nichts Neues -> in jeder Tenant-Sprache englischer Leertext UND leeres structuredContent", async () => {
  await withGateway({ body: { entries: [], remaining: 0 } }, async () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const handlers = captureTools({ language });
      const result = await handlers.get("check_inbox")({});
      assert.equal(toolText(result), MCP_TEXTS.en.emptyInbox, `${language}: der Leertext ist englisch`);
      assert.deepEqual(result.structuredContent, { entries: [], remaining: 0 });
    }
    const de = await captureTools({ language: "de" }).get("check_inbox")({});
    assert.equal(toolText(de), "No new calls.", "auch bei deutscher Sitzung englisch");
  });
});

test("INBOX-P3 (g): include_seen wird unveraendert durchgereicht, Default ist false, ohne Angabe einer Sprache wird Englisch angefragt", async () => {
  const captured = [];
  await withGateway({ body: { entries: [], remaining: 0 }, captured }, async () => {
    const handlers = captureTools({ language: "de" });
    await handlers.get("check_inbox")({});
    await handlers.get("check_inbox")({ include_seen: true });
    await handlers.get("check_inbox")({ include_seen: "true" });
  });
  assert.deepEqual(captured, [
    { include_seen: false, language: "en" },
    { include_seen: true, language: "en" },
    { include_seen: "true", language: "en" },
  ]);
});

test("INBOX-P3 (h): degradierte Gateway-Antwort wird in jeder Sprache zur sauberen englischen Tool-Fehlermeldung", async () => {
  await withGateway({ body: {} }, async () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const handlers = captureTools({ language });
      const result = await handlers.get("check_inbox")({});
      assert.equal(result.isError, true);
      assert.equal(toolText(result), MCP_TEXTS.en.errors.upstream_incomplete, `${language}: der Fehlertext ist englisch`);
    }
  });
});

test("INBOX-P3 (i, E2E): erster Aufruf liefert den Eintrag, zweiter ist eindeutig leer, dritter mit include_seen liefert ihn erneut", async () => {
  const seed = seedState({ calls: [qualifiedCall({ transcript: [{ role: "caller", text: GESAGT }] })] });
  const srv = await starteHermesAufTestdatenbank({ seed });
  try {
    const first = await readToolResult(
      await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("check_inbox", {})),
    );
    const firstEntries = first.structuredContent.entries;
    assert.equal(firstEntries.length, 1);
    assert.equal(firstEntries[0].call_id, "call_inbox_p3");
    assert.equal(first.structuredContent.remaining, 0);
    const { tools } = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method: "tools/list" }));
    const { entries: angekuendigt } = tools.find((tool) => tool.name === "check_inbox").outputSchema.properties;
    assert.deepEqual(new Set(Object.keys(firstEntries[0])), new Set(Object.keys(angekuendigt.items.properties)), "check_inbox liefert genau die angekuendigten Felder");
    assert.ok(!JSON.stringify(first).includes(GESAGT), "die Antwort traegt kein Transkript");

    const storeAfterFirst = await srv.leseSpeicher();
    assert.notEqual(storeAfterFirst.calls[0].inboxSeenAt, null);

    const second = await readToolResult(
      await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("check_inbox", {})),
    );
    assert.deepEqual(second.structuredContent, { entries: [], remaining: 0 });
    assert.equal(toolText(second), "No new calls.", "der Leertext ueber /mcp ist bei Sitzungssprache de englisch");

    const third = await readToolResult(
      await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("check_inbox", { include_seen: true })),
    );
    assert.equal(third.structuredContent.entries.length, 1);
  } finally {
    await srv.stop();
  }
});

test("INBOX-P3 (k): list_action_items meldet eine Gateway-Antwort ohne actionItems in jeder Sprache englisch als unvollstaendig", async () => {
  await withGateway({ body: {} }, async () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const handlers = captureTools({ language });
      const result = await handlers.get("list_action_items")({});
      assert.equal(result.isError, true);
      assert.equal(toolText(result), MCP_TEXTS.en.errors.upstream_incomplete, `${language}: der Fehlertext ist englisch`);
    }
  });
});
