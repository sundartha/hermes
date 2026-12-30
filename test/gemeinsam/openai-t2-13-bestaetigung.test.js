import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { stdioServerTransport } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "./vorspann-fahrzeug.js";

const TARGET = "+4915112340099";
const OBJECTIVE = "Termin vereinbaren";

test("(h) stdio (echter Kindprozess): place_call Rundlauf ueber einen echten tools/call", async () => {
  const gateway = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ALLOWED_COUNTRY_CODES: "*",
    },
  });
  const { transport, stderr } = stdioServerTransport({ GATEWAY_URL: gateway.localUrl, MCP_UI_ENABLED: "true" });
  const client = new Client({ name: "hermes-t2-13-stdio-client", version: "0.0.0" });
  try {
    await client.connect(transport);
    const before = (await gateway.leseSpeicher()).calls.length;
    const placed = await client.callTool({
      name: "place_call",
      arguments: { to: TARGET, objective: OBJECTIVE, opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", language: "de" },
    });
    assert.notEqual(placed.isError, true, `place_call ueber stdio (stderr: ${stderr.text})`);
    assert.ok(placed.structuredContent.call_id, "call_id vorhanden");
    assert.equal((await gateway.leseSpeicher()).calls.length, before + 1, "genau EIN Anruf entstanden");
  } finally {
    await client.close();
    await gateway.stop();
  }
});
