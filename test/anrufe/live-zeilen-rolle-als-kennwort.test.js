import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp-tools.js";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { anrufkarteSeite } from "../helpers/widget-seite.js";
import { BESCHRIFTUNGEN_META_KEY, SPRACHE_META_KEY, beschriftungenFuer } from "../helpers/widget-beschriftungen-de-fr.js";

const HTTP_OK = 200;
const WIDGETS = await ausgelieferteWidgets();
const ANRUF_ID = "call_live_zeilen";
const BESCHRIFTUNG_GEGENSEITE = "Correspondant";
const VORSAETZE = ["Agent: ", "Gegenseite: ", "Other party: ", "Interlocuteur: "];

const LAUFENDER_ANRUF = {
  id: ANRUF_ID,
  direction: "outbound",
  to: "+33612345678",
  status: "active",
  language: "de",
  startedAt: "2026-11-18T10:00:00.000Z",
  answeredAt: "2026-11-18T10:00:05.000Z",
  transcript: [
    { role: "agent", text: "Guten Tag" },
    { role: "callee", text: "Hallo" },
  ],
};
const ERWARTETE_ZEILEN = [
  { role: "agent", text: "Guten Tag" },
  { role: "counterparty", text: "Hallo" },
];

async function statusLesen(language) {
  const server = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(LAUFENDER_ANRUF));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  const handlers = new Map();
  registerTools(
    { registerTool: (name, _config, handler) => handlers.set(name, handler), registerResource() {} },
    { identity: null, scopedTenant: "tenant_live_zeilen", language },
  );
  try {
    return await handlers.get("get_call_status")({ call_id: ANRUF_ID, language });
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("get_call_status liefert die letzten Zeilen als Rolle und Text, ohne Rollenvorsatz, in structuredContent und im Text an das Modell", async () => {
  const antwort = await statusLesen("fr");
  const [inhalt] = antwort.content;
  assert.deepEqual(antwort.structuredContent.last_transcript_lines, ERWARTETE_ZEILEN, "je Zeile das Kennwort agent oder counterparty und der gesprochene Text");
  assert.deepEqual(JSON.parse(inhalt.text).last_transcript_lines, ERWARTETE_ZEILEN, "der Text an das Modell traegt dieselben Zeilen");
  for (const vorsatz of VORSAETZE) {
    assert.ok(!inhalt.text.includes(vorsatz), `kein Rollenvorsatz "${vorsatz}" im Text an das Modell`);
  }
});

test("Anrufkarte mit language fr beschriftet die Zeile der Gegenseite aus hermes/labels, die des Agenten mit Hermes, und zeigt den Text woertlich", async () => {
  const antwort = await statusLesen("fr");
  const karte = anrufkarteSeite(WIDGETS.call, ANRUF_ID);
  const meta = {
    [SPRACHE_META_KEY]: "fr",
    [BESCHRIFTUNGEN_META_KEY]: { ...beschriftungenFuer("fr"), "Other party": BESCHRIFTUNG_GEGENSEITE },
  };
  karte.melde({ _meta: meta, structuredContent: antwort.structuredContent });
  const zeilen = karte.wurzel.querySelector('[data-mcp="last_transcript_lines"]').children;
  assert.equal(zeilen.length, ERWARTETE_ZEILEN.length, "je Zeile ein Eintrag in der Karte");
  const texteIn = (zeile) => zeile.nachfahren().map((knoten) => knoten.textContent);
  const [agentZeile, gegenZeile] = zeilen;
  assert.ok(texteIn(agentZeile).includes("Hermes"), `die Zeile des Agenten ist mit Hermes beschriftet: ${agentZeile.textContent}`);
  assert.ok(texteIn(agentZeile).includes("Guten Tag"), `die Zeile des Agenten zeigt den Text woertlich: ${agentZeile.textContent}`);
  assert.ok(texteIn(gegenZeile).includes(BESCHRIFTUNG_GEGENSEITE), `die Zeile der Gegenseite traegt die Beschriftung aus hermes/labels: ${gegenZeile.textContent}`);
  assert.ok(texteIn(gegenZeile).includes("Hallo"), `die Zeile der Gegenseite zeigt den Text woertlich: ${gegenZeile.textContent}`);
});
