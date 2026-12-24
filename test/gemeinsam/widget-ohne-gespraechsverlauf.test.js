import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const METHOD_TOOL_RESULT = "ui/notifications/tool-result";
const WIDGETS = await ausgelieferteWidgets();
const SKRIPT_CALL = kartenSkript(WIDGETS.call);

function element() {
  const attrs = {};
  const kinder = [];
  return {
    textContent: "",
    className: "",
    style: {},
    kinder,
    get firstChild() {
      return kinder[0] ?? null;
    },
    getAttribute: (name) => attrs[name] ?? null,
    setAttribute: (name, wert) => {
      attrs[name] = String(wert);
    },
    removeAttribute: (name) => {
      delete attrs[name];
    },
    appendChild: (kind) => kinder.push(kind),
    removeChild: (kind) => kinder.splice(kinder.indexOf(kind), 1),
    addEventListener() {},
  };
}

function widgetImBrowser(sprache, status) {
  const elemente = new Map();
  const hole = (selektor) => {
    if (!elemente.has(selektor)) elemente.set(selektor, element());
    return elemente.get(selektor);
  };
  const erzeugt = [];
  const erzeuge = () => {
    const neu = element();
    erzeugt.push(neu);
    return neu;
  };
  const hoerer = [];
  const gesendet = [];
  const sandbox = {
    __hermesUiReady: true,
    parent: { postMessage: (nachricht) => gesendet.push(nachricht) },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };
  sandbox.window = sandbox;
  sandbox.document = {
    documentElement: { lang: "" },
    readyState: "complete",
    body: element(),
    querySelector: hole,
    querySelectorAll: () => [...elemente.values()].filter((el) => el.getAttribute("data-i18n") !== null),
    createElement: erzeuge,
    addEventListener() {},
  };
  sandbox.addEventListener = (art, h) => {
    if (art === "message") hoerer.push(h);
  };
  sandbox.CustomEvent = function CustomEvent(art) {
    this.type = art;
  };
  sandbox.dispatchEvent = () => {};
  vm.createContext(sandbox);
  vm.runInContext(SKRIPT_CALL, sandbox);
  hole('[data-mcp="call_id"]').textContent = "call_1";
  const sende = (daten) => hoerer.forEach((h) => h({ data: daten }));
  sende({
    method: METHOD_TOOL_RESULT,
    params: {
      _meta: anrufMeta(sprache),
      structuredContent: { call_id: "call_1", status, duration_s: 5, last_transcript_lines: [], failure_reason: null },
    },
  });
  const abruf = (name) => gesendet.filter((n) => n.params?.name === name).at(-1);
  const texteIn = (el) => [el.textContent, ...el.kinder.flatMap(texteIn)];
  return {
    beantworte: (name, antwort) => sende({ id: abruf(name).id, result: antwort }),
    sichtbareTexte: () => [...elemente.values(), ...erzeugt].flatMap(texteIn).join("\n"),
  };
}

const ERGEBNIS = { call_id: "call_1", outcome: null, next_step: null, result_summary: "Termin gebucht.", objective_achieved: true };
const DREI = [
  { role: "agent", text: "Guten Tag, hier ist Hermes." },
  { role: "counterparty", text: "Ja, bitte?" },
  { role: "agent", text: "Ich moechte einen Termin." },
];

test("#8555 K5.3: die Anrufkarte hat keinen Block fuer den Gespraechsverlauf mehr", () => {
  for (const spur of [/data-chat\b/, /data-row="chat"/, /data-i18n="Conversation"/]) {
    assert.equal(spur.test(WIDGETS.call), false, `die ausgelieferte Karte enthaelt noch ${spur}`);
  }
});

for (const status of ["completed", "failed"]) {
  test(`#8555 K5.3: nach Status ${status} zeigt die Karte keine Zeile des Gespraechs, auch wenn eine Antwort noch ein _meta.transcript traegt`, () => {
    const widget = widgetImBrowser("de", status);
    widget.beantworte("get_call_result", { structuredContent: ERGEBNIS, content: [], _meta: { transcript: DREI } });
    const sichtbar = widget.sichtbareTexte();
    assert.ok(sichtbar.includes("Termin gebucht."), `Voraussetzung: die Karte hat die Antwort verarbeitet, sichtbar war: ${sichtbar}`);
    for (const { text } of DREI) assert.ok(!sichtbar.includes(text), `"${text}" steht auf der Karte`);
  });
}
