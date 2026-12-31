import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mcpServerOptions } from "../../src/mcp/mcp-server-info.js";
import { seedState, mcpPost, readToolResult } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { ersteStdioAntwort } from "../gemeinsam/stdio-antwort.js";

const ZEITGRENZE_MS = 120_000;
const UI_CAPABILITY_KEY = "io.modelcontextprotocol/ui";
const CAPABILITIES_KEY = "capabilities";

const CLIENTS = Object.freeze([
  { client: "ohne UI-Faehigkeit", capabilities: {} },
  { client: "mit UI-Faehigkeit", capabilities: { extensions: { [UI_CAPABILITY_KEY]: { mimeTypes: ["text/html;profile=mcp-app"] } } } },
]);

let uiAus;
let uiAn;

before(async () => {
  [uiAus, uiAn] = await Promise.all([
    starteHermesAufTestdatenbank({ seed: seedState({}), env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" } }),
    starteHermesAufTestdatenbank({ seed: seedState({}), env: { MCP_UI_ENABLED: "true" } }),
  ]);
}, { timeout: ZEITGRENZE_MS });

after(() => Promise.all([uiAus?.stop(), uiAn?.stop()]), { timeout: ZEITGRENZE_MS });

function initializeBody(id, capabilities = {}) {
  return {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities,
      clientInfo: { name: "p10a-h3-client", version: "0.0.0" },
    },
  };
}

async function uiErweiterungUeberHttp(srv, capabilities) {
  const res = await mcpPost(`${srv.localUrl}/mcp`, null, initializeBody(1, capabilities));
  const { serverInfo, capabilities: angebot } = await readToolResult(res);
  assert.equal(serverInfo.name, "hermes", "initialize ist beantwortet");
  return angebot.extensions?.[UI_CAPABILITY_KEY];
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

for (const { client, capabilities } of CLIENTS) {
  test(`P10a (H3, Fall 2 und 4 - HTTP): bei MCP_UI_ENABLED=false bekommt ein Client ${client} keine UI-Extension, auch nicht durch CONSULT_ENABLED und ASSISTANT_CONTEXT_ENABLED`, { timeout: ZEITGRENZE_MS }, async () => {
    assert.equal(await uiErweiterungUeberHttp(uiAus, capabilities), undefined);
  });

  test(`P10a (H3, Fall 2 - HTTP): bei MCP_UI_ENABLED=true bekommt ein Client ${client} die UI-Extension mit dem MIME-Typ der Karten`, { timeout: ZEITGRENZE_MS }, async () => {
    assert.deepEqual(await uiErweiterungUeberHttp(uiAn, capabilities), { mimeTypes: ["text/html;profile=mcp-app"] });
  });
}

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
