import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mcpServerOptions } from "../../src/mcp-server-info.js";
import { UI_CAPABILITY_KEY } from "../../src/ui/contract.ts";
import { seedState, mcpPost, readToolResult, ROOT, BASE_ENV, MCP_STDIO_ARGS } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";

const RAW_STDIO_TIMEOUT_MS = 8000;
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
  const child = spawn(process.execPath, MCP_STDIO_ARGS, {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...env }),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderrOutput = "";
  child.stderr.on("data", (chunk) => {
    stderrOutput += chunk.toString();
  });
  let buffer = "";
  const pendingMessages = [];
  const pendingWaiters = [];
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let newlineIndex;
    while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
      buffer = buffer.slice(newlineIndex + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      const waiter = pendingWaiters.shift();
      if (waiter) waiter(message);
      else pendingMessages.push(message);
    }
  });
  function nextMessage() {
    if (pendingMessages.length > 0) return Promise.resolve(pendingMessages.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Kein stdio-JSON-RPC-Antwort innerhalb ${RAW_STDIO_TIMEOUT_MS}ms (stderr: ${stderrOutput})`));
      }, RAW_STDIO_TIMEOUT_MS);
      pendingWaiters.push((message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  }
  function send(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  try {
    send(initializeBody(1));
    const response = await nextMessage();
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return { capabilities: response.result?.capabilities, stderrOutput: () => stderrOutput };
  } finally {
    child.kill();
  }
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

test("P10a (H3, Fall 3 - stdio): der Kindprozess (src/mcp-server.js) traegt keine io.modelcontextprotocol/ui-Extension, wenn MCP_UI_ENABLED=false", async () => {
  const { capabilities, stderrOutput } = await rawStdioInitialize({});
  assert.equal(
    capabilities?.extensions?.[UI_CAPABILITY_KEY],
    undefined,
    `keine UI-Extension bei MCP_UI_ENABLED=false (stderr: ${stderrOutput()})`,
  );
});

test("P10a (H3, Fall 3 - stdio, Positivkontrolle): der Kindprozess traegt die Extension bei MCP_UI_ENABLED=true", async () => {
  const { capabilities, stderrOutput } = await rawStdioInitialize({ MCP_UI_ENABLED: "true" });
  assert.ok(
    capabilities?.extensions?.[UI_CAPABILITY_KEY],
    `MCP_UI_ENABLED=true traegt die io.modelcontextprotocol/ui-Extension (stderr: ${stderrOutput()})`,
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
