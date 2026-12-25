import { test } from "node:test";
import assert from "node:assert/strict";
import { mcpServerOptions } from "../../src/mcp/mcp-server-info.js";
import { seedState, mcpPost, readToolResult } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { ersteStdioAntwort } from "../gemeinsam/stdio-antwort.js";

const ZEITGRENZE_MS = 120_000;
const UI_CAPABILITY_KEY = "io.modelcontextprotocol/ui";
const CAPABILITIES_KEY = "capabilities";

function initializeBody(id) {
  return {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "p10a-h3-client", version: "0.0.0" },
    },
  };
}

async function rawStdioInitialize(env) {
  const { antwort, fehlerausgabe } = await ersteStdioAntwort(initializeBody(1), env);
  return { capabilities: antwort.result?.capabilities, fehlerausgabe };
}

test("P10a (H3, Fall 1): mcpServerOptions traegt keine capabilities, wenn uiEnabled:false - unabhaengig von consultLoop", () => {
  assert.equal(
    Object.hasOwn(mcpServerOptions({ uiEnabled: false, consultLoop: false }), CAPABILITIES_KEY),
    false,
  );
  assert.equal(
    Object.hasOwn(mcpServerOptions({ uiEnabled: false, consultLoop: true }), CAPABILITIES_KEY),
    false,
  );
  const withUi = mcpServerOptions({ uiEnabled: true, consultLoop: false });
  assert.ok(
    withUi.capabilities?.extensions?.[UI_CAPABILITY_KEY],
    "uiEnabled:true traegt die io.modelcontextprotocol/ui-Extension",
  );
});

test("P10a (H3, Fall 2 - HTTP): /mcp initialize traegt keine io.modelcontextprotocol/ui-Extension, wenn MCP_UI_ENABLED=false", async () => {
  const srv = await starteHermesAufPglite({ seed: seedState({}) });
  try {
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, initializeBody(1));
    const result = await readToolResult(res);
    assert.equal(
      result.capabilities?.extensions?.[UI_CAPABILITY_KEY],
      undefined,
      "keine UI-Extension bei MCP_UI_ENABLED=false",
    );
  } finally {
    await srv.stop();
  }
});

test("P10a (H3, Fall 2 - HTTP, Positivkontrolle): /mcp initialize traegt die Extension bei MCP_UI_ENABLED=true", async () => {
  const srv = await starteHermesAufPglite({ seed: seedState({}), env: { MCP_UI_ENABLED: "true" } });
  try {
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, initializeBody(1));
    const result = await readToolResult(res);
    assert.ok(
      result.capabilities?.extensions?.[UI_CAPABILITY_KEY],
      "MCP_UI_ENABLED=true traegt die io.modelcontextprotocol/ui-Extension",
    );
  } finally {
    await srv.stop();
  }
});

test("P10a (H3, Fall 3 - stdio): der Kindprozess (src/mcp-server.js) traegt keine io.modelcontextprotocol/ui-Extension, wenn MCP_UI_ENABLED=false", { timeout: ZEITGRENZE_MS }, async () => {
  const { capabilities, fehlerausgabe } = await rawStdioInitialize({});
  assert.equal(
    capabilities?.extensions?.[UI_CAPABILITY_KEY],
    undefined,
    `keine UI-Extension bei MCP_UI_ENABLED=false (stderr: ${fehlerausgabe})`,
  );
});

test("P10a (H3, Fall 3 - stdio, Positivkontrolle): der Kindprozess traegt die Extension bei MCP_UI_ENABLED=true", { timeout: ZEITGRENZE_MS }, async () => {
  const { capabilities, fehlerausgabe } = await rawStdioInitialize({ MCP_UI_ENABLED: "true" });
  assert.ok(
    capabilities?.extensions?.[UI_CAPABILITY_KEY],
    `MCP_UI_ENABLED=true traegt die io.modelcontextprotocol/ui-Extension (stderr: ${fehlerausgabe})`,
  );
});

test("P10a (H3, Fall 4): CONSULT_ENABLED+ASSISTANT_CONTEXT_ENABLED schalten die UI-Extension NICHT ein", async () => {
  const srv = await starteHermesAufPglite({
    seed: seedState({}),
    env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" },
  });
  try {
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, initializeBody(1));
    const result = await readToolResult(res);
    assert.equal(
      result.capabilities?.extensions?.[UI_CAPABILITY_KEY],
      undefined,
      "consultLoop schaltet capabilities.extensions nicht ein - nur der UI-Master-Schalter tut das",
    );
  } finally {
    await srv.stop();
  }
});
