import vm from "node:vm";

import { kartenSkript } from "../gemeinsam/hilfe-7235-widgets.js";
import { seiteKenntSchluessel, woerterbuch } from "./widget-uebersetzung.js";

const WERKZEUGERGEBNIS = "ui/notifications/tool-result";
const SPRACHE_META_KEY = "hermes/locale";
const ERGEBNISZEILE = '[data-mcp="result_summary"]';
const ERREICHT = "[data-reached-display]";
const NICHT_ZU_SEHEN = "nicht zu sehen";

export function ergebnisbestandAus(html) {
  const { ERGEBNIS_SCHLUESSEL } = woerterbuch();
  seiteKenntSchluessel(html, ERGEBNIS_SCHLUESSEL);
  return Object.freeze([...ERGEBNIS_SCHLUESSEL]);
}

function element() {
  const attribute = new Map();
  const knoten = {
    eigenerText: "",
    kinder: [],
    className: "",
    style: {},
    get textContent() {
      return knoten.eigenerText + knoten.kinder.map((kind) => kind.textContent).join("");
    },
    set textContent(wert) {
      knoten.eigenerText = String(wert);
      knoten.kinder = [];
    },
    get children() {
      return knoten.kinder;
    },
    get firstChild() {
      return knoten.kinder[0] ?? null;
    },
    getAttribute: (name) => attribute.get(name) ?? null,
    setAttribute: (name, wert) => attribute.set(name, String(wert)),
    removeAttribute: (name) => attribute.delete(name),
    appendChild: (kind) => {
      knoten.kinder.push(kind);
      return kind;
    },
    removeChild: (kind) => {
      knoten.kinder.splice(knoten.kinder.indexOf(kind), 1);
      return kind;
    },
    addEventListener() {},
  };
  return knoten;
}

export function anrufkarte(html, browser = {}) {
  const elemente = new Map();
  const hole = (selektor) => {
    if (!elemente.has(selektor)) elemente.set(selektor, element());
    return elemente.get(selektor);
  };
  const hoerer = [];
  const nichts = () => 1;
  const fenster = { __hermesUiReady: true, parent: { postMessage() {} }, setInterval: nichts, clearInterval: nichts, setTimeout: nichts, clearTimeout: nichts, ...browser };
  fenster.window = fenster;
  fenster.addEventListener = (art, fn) => art === "message" && hoerer.push(fn);
  fenster.dispatchEvent = nichts;
  fenster.CustomEvent = class {};
  fenster.document = {
    documentElement: { lang: "" },
    readyState: "complete",
    body: element(),
    querySelector: hole,
    querySelectorAll: () => [],
    createElement: element,
    createTextNode: (text) => Object.assign(element(), { eigenerText: String(text) }),
    addEventListener() {},
  };
  vm.createContext(fenster);
  vm.runInContext(kartenSkript(html), fenster);
  hole('[data-mcp="call_id"]').textContent = "anruf_karte";
  const melde = ({ _meta, structuredContent }) => {
    for (const fn of hoerer) fn({ data: { method: WERKZEUGERGEBNIS, params: { _meta, structuredContent } } });
  };
  return {
    melde,
    empfange: (nachricht) => hoerer.forEach((fn) => fn({ data: nachricht })),
    text: (selektor) => hole(selektor).textContent,
    ergebniszeile: () => hole(ERGEBNISZEILE).textContent,
    sichtbar: (zeile) => hole(`[data-row="${zeile}"]`).style.display !== "none",
    erreicht: () => (hole('[data-row="reached"]').style.display === "" && hole(ERREICHT).textContent) || NICHT_ZU_SEHEN,
  };
}

export function ergebniszeileDerKarte(html, { meta, status = "completed", ergebnis }) {
  const karte = anrufkarte(html);
  const sprache = meta?.[SPRACHE_META_KEY];
  karte.melde({ _meta: meta, structuredContent: { call_id: "anruf_karte", status, duration_s: 5, last_transcript_lines: [], failure_reason: null } });
  karte.melde({ _meta: meta, structuredContent: { call_id: "anruf_karte", ...ergebnis } });
  return { text: karte.ergebniszeile(), sprache, sichtbar: karte.sichtbar("summary"), erreicht: karte.erreicht() };
}
