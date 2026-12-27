import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { MCP_TEXTS } from "../../src/i18n/eingang.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { seedState, seedCall, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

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
      outcome: "Rueckruf zugesagt",
      commitments: ["Unterlagen senden"],
      counterpartyCommitments: ["Rueckruf bis Montag"],
      openPoints: ["Adresse bestaetigen"],
      nextSteps: [{ who: "customer", what: "Termin eintragen", until: null }],
      facts: ["GEHEIM-FACT"],
      reached: "person",
      counterpartyAnswer: { kind: "agreed", text: "Meldet sich bis Montag" },
    },
    inboxEntryAt: "2026-08-21T10:00:00.000Z",
    inboxSeenAt: null,
    ...overrides,
  });
}

function restBodyFor(calls, offeneJeAnruf = {}) {
  const state = seedState({ calls });
  const { entries, remaining } = ops.takeInboxEntries(state, BOOTSTRAP_TENANT_ID, {
    limit: 10,
    includeSeen: false,
    offeneTexte: (callId) => offeneJeAnruf[callId] ?? [],
  });
  return { entries, remaining };
}

const THREE_CALLS_COUNT = 3;

test("INBOX-P3 (a): Text- und structuredContent-Sicht lesen DIESELBE Struktur", async () => {
  const restBody = restBodyFor([
    qualifiedCall({ id: "call_1" }),
    qualifiedCall({ id: "call_2", startedAt: "2026-08-21T09:10:00.000Z" }),
    qualifiedCall({ id: "call_3", startedAt: "2026-08-21T09:15:00.000Z" }),
  ]);
  await withGateway({ body: restBody }, async () => {
    const handlers = captureTools({ language: "de" });
    const result = await handlers.get("check_inbox")({});
    const entries = result.structuredContent.entries;
    assert.equal(entries.length, THREE_CALLS_COUNT);
    const lines = toolText(result).split("\n");
    assert.equal(lines.length, THREE_CALLS_COUNT);
    for (const [i, entry] of entries.entries()) {
      assert.ok(lines[i].includes(entry.call_id));
      assert.ok(lines[i].includes(entry.caller));
      assert.ok(lines[i].includes(entry.at));
      assert.ok(lines[i].includes(entry.summary));
    }
  });
});

test("INBOX-P3 (b): der MCP-Eintrag traegt EXAKT die REST-Schluessel, minus started_at, plus at", async () => {
  const restBody = restBodyFor([qualifiedCall()]);
  await withGateway({ body: restBody }, async () => {
    const handlers = captureTools({ language: "de" });
    const result = await handlers.get("check_inbox")({});
    const mcpEntry = result.structuredContent.entries[0];
    const restEntry = restBody.entries[0];
    const restKeysWithoutStartedAt = Object.keys(restEntry).filter((key) => key !== "started_at");
    const expectedKeys = restKeysWithoutStartedAt.concat("at").sort();
    assert.deepEqual(Object.keys(mcpEntry).sort(), expectedKeys);
    assert.ok(!("started_at" in mcpEntry));
    assert.notEqual(mcpEntry.at, restEntry.started_at);
    assert.equal(mcpEntry.caller, restEntry.caller);
    assert.equal(mcpEntry.reached, "person");
    assert.deepEqual(mcpEntry.counterparty_answer, { kind: "agreed", text: "Meldet sich bis Montag" });
    assert.notDeepEqual(Object.keys({ ...mcpEntry, transcript: [] }).sort(), expectedKeys);
  });
});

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

test("INBOX-P3 (d): die Antwort traegt kein Transkript, kein facts, kein evidence, kein Audio", async () => {
  const restBody = restBodyFor([
    qualifiedCall({
      result: {
        outcome: "Rueckruf zugesagt",
        commitments: [],
        counterpartyCommitments: [],
        openPoints: [],
        nextSteps: [],
        facts: ["GEHEIM-FACT"],
        evidence: ["woertliches Zitat"],
      },
    }),
  ]);
  await withGateway({ body: restBody }, async () => {
    const handlers = captureTools({ language: "de" });
    const result = await handlers.get("check_inbox")({});
    const serialized = JSON.stringify(result);
    for (const forbidden of [
      "transcript",
      "facts",
      "GEHEIM-FACT",
      "evidence",
      "audioUrl",
      "recordingUrl",
      "streamToken",
      "inboxEntryAt",
      "inboxSeenAt",
      "started_at",
    ]) {
      assert.ok(!serialized.includes(forbidden), `Antwort leakt "${forbidden}"`);
    }
    const sabotaged = JSON.stringify({ ...result, transcript: [] });
    assert.ok(sabotaged.includes("transcript"));
  });
});

test("INBOX-P3 (e): action_required haengt ALLEIN an offenen Nachrichten", async () => {
  const withoutActionItems = restBodyFor([qualifiedCall()]);
  await withGateway({ body: withoutActionItems }, async () => {
    const handlers = captureTools({ language: "de" });
    const result = await handlers.get("check_inbox")({});
    const entry = result.structuredContent.entries[0];
    assert.equal(entry.action_required, false);
    assert.deepEqual(entry.next_steps, [{ who: "customer", what: "Termin eintragen", until: null }], "next_steps bleiben trotzdem ausgeliefert");
    assert.ok(entry.open_points.length > 0, "open_points bleiben trotzdem ausgeliefert");
    assert.deepEqual(entry.action_items, []);
  });

  const withActionItem = restBodyFor([qualifiedCall()], { call_inbox_p3: ["Rueckruf notieren"] });
  await withGateway({ body: withActionItem }, async () => {
    const handlers = captureTools({ language: "de" });
    const result = await handlers.get("check_inbox")({});
    const entry = result.structuredContent.entries[0];
    assert.equal(entry.action_required, true);
    assert.deepEqual(entry.action_items, ["Rueckruf notieren"]);
  });
});

test("INBOX-P3 (f): summary=null liefert summary_unavailable=true und in jeder Tenant-Sprache die englische Ersatzzeile", async () => {
  const restBody = restBodyFor([qualifiedCall({ summary: null })]);
  await withGateway({ body: restBody }, async () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const handlers = captureTools({ language });
      const result = await handlers.get("check_inbox")({});
      const entry = result.structuredContent.entries[0];
      assert.equal(entry.summary, null);
      assert.equal(entry.summary_unavailable, true);
      assert.ok(toolText(result).includes(MCP_TEXTS.en.inboxSummaryUnavailable), `${language}: die Ersatzzeile ist englisch`);
    }
    const de = await captureTools({ language: "de" }).get("check_inbox")({});
    assert.ok(toolText(de).includes("Summary unavailable (technical error)."), "auch bei deutscher Sitzung englisch");
  });
});

test("INBOX-P3 (g): include_seen wird unveraendert durchgereicht, Default ist false", async () => {
  const captured = [];
  await withGateway({ body: { entries: [], remaining: 0 }, captured }, async () => {
    const handlers = captureTools({ language: "de" });
    await handlers.get("check_inbox")({});
    await handlers.get("check_inbox")({ include_seen: true });
    await handlers.get("check_inbox")({ include_seen: "true" });
  });
  assert.deepEqual(captured, [
    { include_seen: false },
    { include_seen: true },
    { include_seen: "true" },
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
  const seed = seedState({ calls: [qualifiedCall()] });
  const srv = await starteHermesAufPglite({ seed });
  try {
    const first = await readToolResult(
      await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("check_inbox", {})),
    );
    const firstEntries = first.structuredContent.entries;
    assert.equal(firstEntries.length, 1);
    assert.equal(firstEntries[0].call_id, "call_inbox_p3");
    assert.equal(first.structuredContent.remaining, 0);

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

test("INBOX-P3 (j): jede offene Nachricht steht als eigene eingerueckte Zeile unter dem Eintrag", async () => {
  const restBody = restBodyFor([qualifiedCall()], { call_inbox_p3: ["Rueckruf notieren", "Angebot schicken"] });
  await withGateway({ body: restBody }, async () => {
    const handlers = captureTools({ language: "de" });
    const result = await handlers.get("check_inbox")({});
    const entry = result.structuredContent.entries[0];
    assert.equal(
      toolText(result),
      `[call_inbox_p3] ${entry.caller} | ${entry.at} | Testanliegen` +
        "\n  - Rueckruf notieren\n  - Angebot schicken",
    );
  });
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
