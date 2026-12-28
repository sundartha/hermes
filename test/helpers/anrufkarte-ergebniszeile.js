import vm from "node:vm";

import { kartenSkript } from "../gemeinsam/hilfe-7235-widgets.js";
import { seiteKenntSchluessel, woerterbuch } from "./widget-uebersetzung.js";

const WERKZEUGERGEBNIS = "ui/notifications/tool-result";
const FACH = "[data-fach]";
const SCHRITTE_KNOPF = "[data-steps-toggle]";
const KEINE_SCHRITTE = "[data-no-steps]";
const UHRZEIT = "[data-start-display]";
const LEERRAUM = /\s+/g;

export function ergebnisbestandAus(html) {
  const { ERGEBNIS_SCHLUESSEL } = woerterbuch();
  seiteKenntSchluessel(html, ERGEBNIS_SCHLUESSEL);
  return Object.freeze([...ERGEBNIS_SCHLUESSEL]);
}

export function zeilenIm(knoten) {
  const { children = [], textContent } = knoten;
  if (children.length > 0) return children.flatMap(zeilenIm);
  const zeile = String(textContent).replace(LEERRAUM, " ").trim();
  return zeile ? [zeile] : [];
}

export function kartenKnoten() {
  const attribute = new Map();
  const beimKlick = [];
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
    addEventListener: (art, fn) => {
      if (art === "click") beimKlick.push(fn);
    },
    click: () => beimKlick.forEach((fn) => fn()),
  };
  return knoten;
}

export function anrufkarte(html, browser = {}) {
  const elemente = new Map();
  const hole = (selektor) => {
    if (!elemente.has(selektor)) elemente.set(selektor, kartenKnoten());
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
    body: kartenKnoten(),
    querySelector: hole,
    querySelectorAll: () => [],
    createElement: kartenKnoten,
    createTextNode: (text) => Object.assign(kartenKnoten(), { eigenerText: String(text) }),
    addEventListener() {},
  };
  vm.createContext(fenster);
  vm.runInContext(kartenSkript(html), fenster);
  hole('[data-mcp="call_id"]').textContent = "anruf_karte";
  const melde = ({ _meta, structuredContent }) => {
    for (const fn of hoerer) fn({ data: { method: WERKZEUGERGEBNIS, params: { _meta, structuredContent } } });
  };
  const lesbar = (selektor) => (hole(selektor).style.display === "none" ? [] : zeilenIm(hole(selektor)));
  return {
    melde,
    empfange: (nachricht) => hoerer.forEach((fn) => fn({ data: nachricht })),
    text: (selektor) => hole(selektor).textContent,
    fach: () => zeilenIm(hole(FACH)),
    fussRechts: () => ({ knopf: lesbar(SCHRITTE_KNOPF), text: [KEINE_SCHRITTE, UHRZEIT].flatMap(lesbar) }),
    schalteSchritteUm: () => hole(SCHRITTE_KNOPF).click(),
    sichtbar: (zeile) => hole(`[data-row="${zeile}"]`).style.display !== "none",
  };
}

export function fachNachDemErgebnis(html, { meta, status = "completed", ergebnis }) {
  const karte = anrufkarte(html);
  karte.melde({ _meta: meta, structuredContent: { call_id: "anruf_karte", status, duration_s: 5, last_transcript_lines: [], failure_reason: null } });
  karte.melde({ _meta: meta, structuredContent: { call_id: "anruf_karte", ...ergebnis } });
  return karte.fach();
}
