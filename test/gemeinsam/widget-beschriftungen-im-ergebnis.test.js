import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

import { ANTHROPIC_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { starteUebersetzungsmodell, uebersetzt } from "../helpers/uebersetzungsmodell-attrappe.js";

const HTTP_OK = 200;
const SITZUNGSSPRACHE = "de";
const ANRUFSPRACHE = "fr";
const ERSTE_ANFRAGE = 1;
const BESCHRIFTUNGEN = "hermes/labels";
const SPRACHE = "hermes/locale";
const STICHPROBE = Object.freeze(["Hermes · Call", "Call ended", "Hermes is calling {name}."]);
const FRANZOESISCHER_ANRUF = Object.freeze({
  status: "completed",
  language: ANRUFSPRACHE,
  startedAt: "2026-06-26T09:59:50.000Z",
  endedAt: "2026-06-26T10:02:00.000Z",
  transcript: [{ role: "callee", text: "Bonjour, de quoi s'agit-il ?" }],
});

const modell = await starteUebersetzungsmodell();
process.env.ANTHROPIC_BASE_URL = modell.url;
process.env.ANTHROPIC_API_KEY = ANTHROPIC_SCHLUESSEL_BEISPIEL;
const { registerTools } = await import("../../src/mcp-tools.js");

after(() => modell.close());

const gefragteSprache = (nummer) => modell.systemanweisung(nummer).match(/BCP-47 code "([^"]+)"/)?.[1];

async function mitGateway(anruf, lauf) {
  const gateway = http.createServer((anfrage, antwort) => {
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify(anruf));
  });
  await new Promise((bereit) => gateway.listen(0, "127.0.0.1", bereit));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${String(gateway.address().port)}`;
  try {
    return await lauf();
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    gateway.closeAllConnections();
    await new Promise((fertig) => gateway.close(fertig));
  }
}

function widgetWerkzeug(name) {
  const werkzeuge = new Map();
  const server = {
    registerTool(werkzeugName, _konfiguration, handler) {
      werkzeuge.set(werkzeugName, handler);
    },
    registerResource() {},
  };
  registerTools(server, { identity: null, scopedTenant: "tenant-x", language: SITZUNGSSPRACHE, uiHost: { enabled: true } });
  return werkzeuge.get(name);
}

test("list_calls mit einem franzoesischen Anruf in einer de-Sitzung behaelt die Antwort und die franzoesischen Beschriftungen des Anrufs", async () => {
  const ergebnis = await mitGateway({ calls: [FRANZOESISCHER_ANRUF] }, () => widgetWerkzeug("list_calls")({ language: SITZUNGSSPRACHE }));

  assert.notEqual(ergebnis.isError, true, `das Werkzeug antwortet ohne Fehler: ${JSON.stringify(ergebnis)}`);
  assert.equal(ergebnis.structuredContent?.calls?.length, 1, "structuredContent mit dem einen Anruf bleibt im Werkzeugergebnis erhalten");
  assert.equal(ergebnis.content?.[0]?.type, "text", "content bleibt im Werkzeugergebnis erhalten");
  assert.equal(ergebnis._meta?.[SPRACHE], ANRUFSPRACHE, "die Widget-Sprache ist die Sprache des Anrufs");
  assert.equal(modell.anfragen(), ERSTE_ANFRAGE, "nur die Beschriftungen des Anrufs werden erzeugt, nicht die der Sitzungssprache");
  assert.equal(gefragteSprache(ERSTE_ANFRAGE), ANRUFSPRACHE, "erzeugt wird in der Sprache des Anrufs");
  const beschriftungen = ergebnis._meta?.[BESCHRIFTUNGEN] ?? {};
  for (const schluessel of STICHPROBE) {
    assert.equal(
      beschriftungen[schluessel],
      uebersetzt(schluessel, ERSTE_ANFRAGE),
      `unter ${BESCHRIFTUNGEN} steht die franzoesische Beschriftung des Anrufs fuer "${schluessel}"`,
    );
  }
});
