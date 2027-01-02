import { test } from "node:test";
import assert from "node:assert/strict";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";

import { BASE_ENV, ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { skriptLauf } from "./skript-lauf.js";

const ANMELDUNG = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "npm-run-mcp", version: "0.0.0" } },
};

test("npm run mcp startet den MCP-Server, und er antwortet einem Assistenten über stdio als hermes", { timeout: 120_000 }, async () => {
  const { stdout, ausgabe } = await skriptLauf("npm run mcp", ["npm", "run", "--silent", "mcp"], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, npm_config_update_notifier: "false" }),
    input: `${JSON.stringify(ANMELDUNG)}\n`,
  });
  assert.match(stdout, /"serverInfo":\{"name":"hermes"/, `Ausgabe von npm run mcp:\n${ausgabe}`);
});
