import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp-tools.js";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { anruflisteSeite } from "../helpers/widget-seite.js";

const HTTP_OK = 200;
const WIDGETS = await ausgelieferteWidgets();
const ANZEIGE_FORMAT = Object.freeze({ weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

const BEGINN_DE = "2026-11-18T10:00:00.000Z";
const BEGINN_FR = "2026-11-18T11:30:00.000Z";
const BEGINN_ES = "2026-11-18T13:45:00.000Z";
const BEGINN_FR_ALS_ZAHL = Date.parse(BEGINN_FR);

const ANRUFE = [
  { id: "c_de", direction: "outbound", to: "+4917212345678", status: "completed", language: "de", startedAt: BEGINN_DE, transcript: [] },
  { id: "c_fr", direction: "outbound", to: "+33612345678", status: "completed", language: "fr", startedAt: BEGINN_FR_ALS_ZAHL, transcript: [] },
  { id: "c_es", direction: "inbound", from: "+34911234567", status: "completed", language: "es", startedAt: BEGINN_ES, transcript: [] },
];
const ERWARTETER_BEGINN = Object.freeze({ c_de: BEGINN_DE, c_fr: BEGINN_FR, c_es: BEGINN_ES });

async function listeLesen(language) {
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
    { identity: null, scopedTenant: "tenant_startzeit", language },
  );
  try {
    return await handlers.get("list_calls")({ language });
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("list_calls liefert startedAt je Eintrag als ISO-Zeit, auch wenn der Anruf die Zeit als Zahl gespeichert hat", async () => {
  const antwort = await listeLesen("de");
  const beginn = Object.fromEntries(antwort.structuredContent.calls.map((eintrag) => [eintrag.id, eintrag.startedAt]));
  assert.deepEqual(beginn, ERWARTETER_BEGINN, "startedAt ist je Eintrag die ISO-Zeit, gleich in welcher Sprache der Anruf lief");
});

test("list_calls: die Textzeile an das Modell enthaelt dieselbe ISO-Zeit wie der Eintrag", async () => {
  const antwort = await listeLesen("de");
  const [inhalt] = antwort.content;
  const zeilen = inhalt.text.split("\n");
  for (const [id, iso] of Object.entries(ERWARTETER_BEGINN)) {
    const zeile = zeilen.find((text) => text.startsWith(`[${id}]`));
    assert.ok(zeile?.includes(` | ${iso}`), `die Textzeile von ${id} nennt die ISO-Zeit ${iso}: ${String(zeile)}`);
  }
});

test("Anrufliste mit language de zeigt jede Startzeit im deutschen Format, auch fuer Anrufe, die auf fr oder es liefen", async () => {
  const antwort = await listeLesen("de");
  const liste = anruflisteSeite(WIDGETS.calls);
  liste.melde({ _meta: antwort._meta, structuredContent: antwort.structuredContent });
  const zeilen = liste.wurzel.querySelector('[data-mcp="calls"]').children;
  assert.equal(zeilen.length, ANRUFE.length, "je Anruf eine Zeile");
  const angezeigt = zeilen.map((zeile) => zeile.querySelector('[data-field="startedAt"]').textContent);
  const erwartet = antwort.structuredContent.calls.map(({ id }) => new Date(ERWARTETER_BEGINN[id]).toLocaleString("de", ANZEIGE_FORMAT));
  assert.deepEqual(angezeigt, erwartet, "die Liste formatiert die ISO-Zeit in der Sprache der Anfrage, nicht in der Sprache des Anrufs");
});
