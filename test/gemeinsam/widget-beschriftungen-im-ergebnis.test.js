import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

import { ANTHROPIC_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { sprachcodeDerAnweisung } from "../helpers/sprachcode-der-anweisung.js";
import { starteUebersetzungsmodell, uebersetzt } from "../helpers/uebersetzungsmodell-attrappe.js";

const HTTP_OK = 200;
const SITZUNGSSPRACHE = "de";
const ANFRAGESPRACHE = "de";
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
const { registerTools } = await import("../../src/mcp/mcp-tools.ts");
const { mitTexterzeugung } = await import("../helpers/texterzeugung.js");

after(() => modell.close());

const gefragteSprache = (nummer) => sprachcodeDerAnweisung(modell.systemanweisung(nummer));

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
  registerTools(server, mitTexterzeugung({ identity: null, scopedTenant: "tenant-x", language: SITZUNGSSPRACHE, uiHost: { enabled: true } }));
  return werkzeuge.get(name);
}

test("list_calls mit einem franzoesischen Anruf und einer Anfrage auf Deutsch behaelt die Antwort und zeigt die deutschen Beschriftungen der Anfrage", async () => {
  const ergebnis = await mitGateway({ calls: [FRANZOESISCHER_ANRUF] }, () => widgetWerkzeug("list_calls")({ language: ANFRAGESPRACHE }));

  assert.notEqual(ergebnis.isError, true, `das Werkzeug antwortet ohne Fehler: ${JSON.stringify(ergebnis)}`);
  assert.equal(ergebnis.structuredContent?.calls?.length, 1, "structuredContent mit dem einen Anruf bleibt im Werkzeugergebnis erhalten");
  assert.equal(ergebnis.content?.[0]?.type, "text", "content bleibt im Werkzeugergebnis erhalten");
  assert.equal(ergebnis._meta?.[SPRACHE], ANFRAGESPRACHE, "die Widget-Sprache ist die Sprache der Anfrage, nicht die des Anrufs");
  assert.equal(modell.anfragen(), ERSTE_ANFRAGE, "nur die Beschriftungen der Anfragesprache werden erzeugt, nicht die des Anrufs");
  assert.equal(gefragteSprache(ERSTE_ANFRAGE), ANFRAGESPRACHE, "erzeugt wird in der Sprache der Anfrage");
  const beschriftungen = ergebnis._meta?.[BESCHRIFTUNGEN] ?? {};
  for (const schluessel of STICHPROBE) {
    assert.equal(
      beschriftungen[schluessel],
      uebersetzt(schluessel, ERSTE_ANFRAGE),
      `unter ${BESCHRIFTUNGEN} steht die deutsche Beschriftung der Anfrage fuer "${schluessel}"`,
    );
  }
});
