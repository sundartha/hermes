import assert from "node:assert/strict";
import vm from "node:vm";
import { test } from "node:test";

import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const KARTE = (await ausgelieferteWidgets()).call;
const EIGENER_BLOCK = kartenSkript(KARTE);

const SELEKTOREN = [
  "[data-hud-phase]",
  "[data-hud-em]",
];

function element() {
  return {
    _text: "",
    className: "",
    children: [],
    style: {},
    attrs: {},
    get firstChild() {
      return this.children[0] ?? null;
    },
    get textContent() {
      return this._text;
    },
    set textContent(wert) {
      this._text = wert;
      this.children = [];
    },
    appendChild(kind) {
      this.children.push(kind);
      return kind;
    },
    removeChild() {},
    removeAttribute() {},
    setAttribute(name, wert) {
      this.attrs[name] = wert;
      if (name === "class") this.className = wert;
    },
    addEventListener() {},
  };
}

function dokument() {
  const nachSelektor = new Map(SELEKTOREN.map((selektor) => [selektor, element()]));
  return {
    nachSelektor,
    querySelector: (selektor) => nachSelektor.get(selektor) ?? null,
    querySelectorAll: () => [],
    documentElement: { lang: "" },
    createElement: element,
  };
}

const nachricht = (structuredContent, meta) => ({
  jsonrpc: "2.0",
  method: "ui/notifications/tool-result",
  params: { structuredContent, _meta: meta },
});

function starteKarte(doc) {
  const sandbox = { document: doc, parent: { postMessage() {} }, CustomEvent: function CustomEvent(typ) { this.type = typ; } };
  sandbox.window = sandbox;
  const lauscher = [];
  sandbox.addEventListener = (typ, handler) => typ === "message" && lauscher.push(handler);
  sandbox.dispatchEvent = () => {};
  sandbox.setInterval = () => 1;
  sandbox.clearInterval = () => {};
  sandbox.setTimeout = () => 1;
  sandbox.clearTimeout = () => {};
  vm.createContext(sandbox);
  vm.runInContext(EIGENER_BLOCK, sandbox);
  return (structuredContent, meta) =>
    lauscher.forEach((handler) => handler({ data: nachricht(structuredContent, meta) }));
}

const ergebnis = (status) => ({ call_id: "call_q", status, duration_s: 0, last_transcript_lines: [], failure_reason: null });

test("queued: die Anrufkarte sagt, dass Hermes auf eine freie Leitung wartet", () => {
  const doc = dokument();
  const sende = starteKarte(doc);
  sende(ergebnis("queued"));
  assert.equal(doc.nachSelektor.get("[data-hud-phase]").textContent, "Hermes is waiting for a free line.");
});
