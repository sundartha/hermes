import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp-tools.js";

const HTTP_OK = 200;

const ANRUFE = [
  { id: "c1", direction: "outbound", to: "+4917212345678", status: "completed", startedAt: "2026-11-18T10:00:00.000Z", summary: "Termin gebucht.", transcript: [] },
  { id: "c2", direction: "inbound", from: "+49170000000", status: "completed", startedAt: "2026-11-18T11:00:00.000Z", transcript: [] },
  { id: "c3", direction: "outbound", status: "completed", startedAt: "2026-11-18T12:00:00.000Z", transcript: [] },
  { id: "c4", direction: "inbound", status: "completed", startedAt: "2026-11-18T13:00:00.000Z", transcript: [] },
];

async function listeLesen() {
  const server = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify({ calls: ANRUFE }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  const handlers = new Map();
  registerTools(
    { registerTool: (name, _config, handler) => handlers.set(name, handler), registerResource() {} },
    { identity: null, scopedTenant: "tenant_liste", language: "de" },
  );
  try {
    return await handlers.get("list_calls")({ language: "de" });
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("list_calls: jede Textzeile nennt Richtung, Gegenstelle, Status und Zeit, die Zusammenfassung nur wenn sie da ist", async () => {
  const antwort = await listeLesen();
  const [inhalt] = antwort.content;
  const zeilen = inhalt.text.split("\n");
  const [c1, c2, c3, c4] = antwort.structuredContent.calls;
  assert.deepEqual(zeilen, [
    `[c1] -> +4917212345678 | completed | ${c1.startedAt} | Termin gebucht.`,
    `[c2] <- +49170000000 | completed | ${c2.startedAt}`,
    `[c3] -> null | completed | ${c3.startedAt}`,
    `[c4] <- null | completed | ${c4.startedAt}`,
  ]);
});
