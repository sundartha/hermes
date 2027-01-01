import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.ts";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const HTTP_OK = 200;

const ANRUFE = [
  { id: "c1", direction: "outbound", to: "+4917212345678", status: "completed", startedAt: "2026-11-18T10:00:00.000Z", answeredAt: "2026-11-18T10:00:05.000Z", summary: "Termin\ngebucht.", result: { reached: "person", counterpartyAnswer: null, nextSteps: [] }, transcript: [] },
  { id: "c2", direction: "inbound", from: "+49170000000", status: "completed", startedAt: "2026-11-18T11:00:00.000Z", transcript: [] },
  { id: "c3", direction: "outbound", status: "completed", startedAt: "2026-11-18T12:00:00.000Z", answeredAt: "2026-11-18T12:00:05.000Z", transcript: [] },
  { id: "c4", direction: "inbound", status: "completed", startedAt: "2026-11-18T13:00:00.000Z", transcript: [] },
];

async function listeLesen(anrufe = ANRUFE) {
  const optionen = mitTexterzeugung({ identity: null, scopedTenant: "tenant_liste", language: "de" });
  const server = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify({ calls: anrufe }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  const handlers = new Map();
  registerTools(
    { registerTool: (name, _config, handler) => handlers.set(name, handler), registerResource() {} },
    optionen,
  );
  try {
    return await handlers.get("list_calls")({ language: "de" });
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("list_calls: jede Textzeile nennt Richtung, Gegenstelle, Status und Zeit als ISO-Zeit, das Ergebnis nur wenn es da ist, und bleibt auch bei einer mehrzeiligen Zusammenfassung eine Zeile", async () => {
  const antwort = await listeLesen();
  const [inhalt] = antwort.content;
  const [mitErgebnis, ...ohneErgebnis] = inhalt.text.split("\n");
  const anfang = "[c1] -> +4917212345678 | completed | 2026-11-18T10:00:00.000Z | ";
  assert.ok(mitErgebnis.startsWith(anfang), mitErgebnis);
  assert.match(mitErgebnis.slice(anfang.length), /Termin gebucht\./);
  assert.deepEqual(ohneErgebnis, [
    "[c2] <- +49170000000 | completed | 2026-11-18T11:00:00.000Z",
    "[c3] -> null | completed | 2026-11-18T12:00:00.000Z",
    "[c4] <- null | completed | 2026-11-18T13:00:00.000Z",
  ], "die Textzeile an das Modell traegt die ISO-Zeit, kein formatiertes Datum");
  assert.deepEqual(
    antwort.structuredContent.calls.map((eintrag) => eintrag.startedAt),
    ANRUFE.map((anruf) => anruf.startedAt),
    "startedAt steht je Eintrag als ISO-Zeit",
  );
});

test("list_calls: ein als Zahl gespeichertes startedAt kommt als ISO-Zeit, in structuredContent und in der Textzeile", async () => {
  const iso = "2026-11-18T10:00:00.000Z";
  const anruf = { id: "c_zahl", direction: "outbound", to: "+4917212345678", status: "completed", startedAt: Date.parse(iso), answeredAt: "2026-11-18T10:00:05.000Z", transcript: [] };
  const antwort = await listeLesen([anruf]);
  const [eintrag] = antwort.structuredContent.calls;
  assert.equal(eintrag.startedAt, iso, "startedAt als Zahl wird zur ISO-Zeit");
  assert.equal(antwort.content[0].text, `[c_zahl] -> +4917212345678 | completed | ${iso}`, "die Textzeile nennt dieselbe ISO-Zeit");
});

test("list_calls: die Textzeile nennt beschriftet, wer erreicht wurde und welche Schritte offen sind, und trennt die Angaben voneinander", async () => {
  const nextSteps = [
    { who: "assistant", what: "Praxis zurückrufen", until: null },
    { who: null, what: "Unterlagen mitbringen", until: null },
  ];
  const antwort = await listeLesen([{ ...ANRUFE[0], result: { reached: "person", counterpartyAnswer: null, nextSteps } }]);
  const zeile = antwort.content[0].text;
  assert.match(zeile, /\breached\b[^\p{L}]+person\b/iu, `wer erreicht wurde, steht beschriftet und als eigenes Wort da: ${zeile}`);
  assert.match(zeile, /\bnext steps\b[^\p{L}]+assistant\b[^\p{L}]+Praxis zurückrufen/iu, `der erste Schritt steht beschriftet und mit Zuständigem da: ${zeile}`);
  assert.match(zeile, /Praxis zurückrufen[^\p{L}]+Unterlagen mitbringen/u, `der Schritt ohne Zuständigen folgt getrennt und ohne fremden Text: ${zeile}`);
});
