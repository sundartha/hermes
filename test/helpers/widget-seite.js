import vm from "node:vm";
import { parsers } from "prettier/plugins/html";

import { skriptbloecke } from "../gemeinsam/hilfe-7235-widgets.js";

const WERKZEUGERGEBNIS = "ui/notifications/tool-result";
const OHNE_DOM = new Set(["script", "style", "head", "template"]);

class Knoten {
  constructor(tag, attribute = {}) {
    this.tagName = tag;
    this.attribute = new Map(Object.entries(attribute));
    this.kinder = [];
    this.eigenerText = "";
    this.style = {};
    this.className = attribute.class ?? "";
    this.classList = {
      add: (name) => this.klassen(name, true),
      remove: (name) => this.klassen(name, false),
      toggle: (name, an) => this.klassen(name, an ?? !this.className.split(" ").includes(name)),
      contains: (name) => this.className.split(" ").includes(name),
    };
  }

  klassen(name, an) {
    const liste = this.className.split(" ").filter((klasse) => klasse && klasse !== name);
    this.className = (an ? [...liste, name] : liste).join(" ");
  }

  get textContent() {
    return this.eigenerText + this.kinder.map((kind) => kind.textContent).join("");
  }

  set textContent(wert) {
    this.eigenerText = String(wert);
    this.kinder = [];
  }

  get children() {
    return this.kinder;
  }

  get firstChild() {
    return this.kinder[0] ?? null;
  }

  setAttribute(name, wert) {
    this.attribute.set(name, String(wert));
  }

  getAttribute(name) {
    return this.attribute.has(name) ? this.attribute.get(name) : null;
  }

  hasAttribute(name) {
    return this.attribute.has(name);
  }

  removeAttribute(name) {
    this.attribute.delete(name);
  }

  appendChild(kind) {
    this.kinder.push(kind);
    return kind;
  }

  insertBefore(kind, vor) {
    const stelle = this.kinder.indexOf(vor);
    this.kinder.splice(stelle < 0 ? this.kinder.length : stelle, 0, kind);
    return kind;
  }

  removeChild(kind) {
    this.kinder.splice(this.kinder.indexOf(kind), 1);
    return kind;
  }

  addEventListener() {}

  nachfahren() {
    return this.kinder.flatMap((kind) => [kind, ...kind.nachfahren()]);
  }

  passt(teil) {
    const attribut = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(teil);
    if (attribut) return this.attribute.has(attribut[1]) && (attribut[2] === undefined || this.attribute.get(attribut[1]) === attribut[2]);
    if (teil.startsWith(".")) return this.className.split(" ").includes(teil.slice(1));
    return this.tagName === teil;
  }

  querySelectorAll(selektor) {
    const teile = selektor.trim().split(/\s+/);
    let treffer = [this];
    for (const teil of teile) treffer = treffer.flatMap((knoten) => knoten.nachfahren().filter((kind) => kind.passt(teil)));
    return [...new Set(treffer)];
  }

  querySelector(selektor) {
    return this.querySelectorAll(selektor)[0] ?? null;
  }
}

function baueKnoten(quelle) {
  const attribute = Object.fromEntries((quelle.attrs ?? []).map(({ name, value }) => [name, value ?? ""]));
  const knoten = new Knoten(quelle.name, attribute);
  for (const kind of quelle.children ?? []) {
    if (kind.kind === "text") knoten.eigenerText += kind.value;
    else if (kind.kind === "element" && !OHNE_DOM.has(kind.name)) knoten.appendChild(baueKnoten(kind));
  }
  return knoten;
}

function koerperAus(html) {
  const suche = (knoten) => {
    if (knoten.kind === "element" && knoten.name === "body") return knoten;
    for (const kind of knoten.children ?? []) {
      const fund = suche(kind);
      if (fund) return fund;
    }
    return null;
  };
  return baueKnoten(suche(parsers.html.parse(html, {})));
}

function seiteFuer(html) {
  const koerper = koerperAus(html);
  const wurzel = new Knoten("html");
  wurzel.appendChild(koerper);
  wurzel.lang = "";
  const hoerer = [];
  const beobachter = [];
  const nichts = () => 1;
  const fenster = { __hermesUiReady: true, parent: { postMessage() {} } };
  Object.assign(fenster, { window: fenster, setInterval: nichts, clearInterval: nichts, setTimeout: nichts, clearTimeout: nichts });
  fenster.requestAnimationFrame = nichts;
  fenster.addEventListener = (art, fn) => art === "message" && hoerer.push(fn);
  fenster.dispatchEvent = nichts;
  fenster.CustomEvent = class {};
  fenster.MutationObserver = class {
    constructor(rueckruf) {
      beobachter.push(rueckruf);
    }
    observe() {}
  };
  fenster.document = {
    documentElement: wurzel,
    readyState: "complete",
    body: koerper,
    defaultView: fenster,
    querySelector: (selektor) => wurzel.querySelector(selektor),
    querySelectorAll: (selektor) => wurzel.querySelectorAll(selektor),
    createElement: (tag) => new Knoten(tag),
    addEventListener: nichts,
  };
  vm.createContext(fenster);
  const melde = ({ _meta, structuredContent }) => {
    for (const fn of hoerer) fn({ data: { method: WERKZEUGERGEBNIS, params: { _meta, structuredContent } } });
    for (const rueckruf of beobachter) rueckruf([]);
  };
  const skripte = skriptbloecke(html);
  const fuehreAus = (teil) => vm.runInContext(skripte.find((code) => code.includes(teil)), fenster);
  return { wurzel, melde, fuehreAus };
}

export function anruflisteSeite(html) {
  const seite = seiteFuer(html);
  seite.fuehreAus("HermesI18n = {");
  seite.fuehreAus("function renderRows");
  seite.fuehreAus("data-kopf");
  return seite;
}

export function anrufkarteSeite(html, callId) {
  const seite = seiteFuer(html);
  seite.fuehreAus("HermesI18n = {");
  seite.fuehreAus("function init()");
  seite.wurzel.querySelector('[data-mcp="call_id"]').textContent = callId;
  return seite;
}
