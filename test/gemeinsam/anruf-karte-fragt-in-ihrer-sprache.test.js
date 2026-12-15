import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { ausgelieferteWidgets, skriptbloecke } from "./hilfe-7235-widgets.js";

const METHOD_TOOL_RESULT = "ui/notifications/tool-result";
const UI_INITIALIZE_ID = 1;
const CALL_ID = "call_sprache_1";
const WIDGETS = await ausgelieferteWidgets();
const SKRIPT_I18N = skriptbloecke(WIDGETS.call).find((code) => code.includes("HermesI18n = {"));
const SKRIPT_CALL = skriptbloecke(WIDGETS.call).find((code) => code.includes("function init()"));

function element() {
  const attrs = {};
  return {
    textContent: "",
    className: "",
    style: {},
    children: [],
    getAttribute: (name) => attrs[name] ?? null,
    setAttribute: (name, wert) => {
      attrs[name] = String(wert);
    },
    removeAttribute: (name) => {
      delete attrs[name];
    },
    appendChild() {},
    removeChild() {},
    addEventListener() {},
  };
}

function karteImBrowser() {
  const elemente = new Map();
  const hole = (selektor) => {
    if (!elemente.has(selektor)) elemente.set(selektor, element());
    return elemente.get(selektor);
  };
  const hoerer = [];
  const gesendet = [];
  const takte = [];
  const zeitgeber = [];
  const documentElement = { lang: "" };
  const sandbox = {
    __hermesUiReady: true,
    parent: { postMessage: (nachricht) => gesendet.push(nachricht) },
    setInterval: (fn) => takte.push(fn),
    clearInterval() {},
    setTimeout: (fn) => zeitgeber.push(fn),
    clearTimeout() {},
  };
  sandbox.window = sandbox;
  sandbox.document = {
    documentElement,
    readyState: "complete",
    body: element(),
    querySelector: hole,
    querySelectorAll: () => [...elemente.values()].filter((el) => el.getAttribute("data-i18n") !== null),
    createElement: element,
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
  vm.runInContext(SKRIPT_I18N, sandbox);
  vm.runInContext(SKRIPT_CALL, sandbox);
  hole('[data-mcp="call_id"]').textContent = CALL_ID;
  const sende = (daten) => hoerer.forEach((h) => h({ data: daten }));
  const anfragen = (werkzeug) => gesendet.filter((n) => n.params?.name === werkzeug);
  return {
    documentElement,
    placeCallErgebnis: (meta) =>
      sende({ method: METHOD_TOOL_RESULT, params: { _meta: meta, structuredContent: { call_id: CALL_ID, status: "dialing" } } }),
    hostMeldet: (locale) => sende({ jsonrpc: "2.0", id: UI_INITIALIZE_ID, result: { hostContext: { locale } } }),
    takt: () => takte.at(-1)(),
    zeitgeberLaeuftAb: () => zeitgeber.at(-1)(),
    anfragen,
    argumente: (werkzeug) => anfragen(werkzeug).map((n) => ({ ...n.params.arguments })),
    antworte: (werkzeug, result) => sende({ jsonrpc: "2.0", id: anfragen(werkzeug).at(-1).id, result }),
  };
}

const STATUS_ENDE = Object.freeze({ call_id: CALL_ID, status: "failed", duration_s: 0, last_transcript_lines: [], failure_reason: null });
const ERGEBNIS_OFFEN = Object.freeze({ call_id: CALL_ID, result_summary: "…", objective_achieved: "unclear", outcome: null, next_step: null });

function ablaufBisZurWiederholung(karte, antwortMeta) {
  karte.takt();
  karte.antworte("get_call_status", { _meta: antwortMeta, structuredContent: STATUS_ENDE });
  karte.antworte("get_call_result", { _meta: antwortMeta, structuredContent: ERGEBNIS_OFFEN });
  karte.zeitgeberLaeuftAb();
}

const FAELLE = [
  { name: "place_call mit es", meta: { "hermes/locale": "es" }, erwartet: "es" },
  { name: "place_call mit pt-br", meta: { "hermes/locale": "pt-br" }, erwartet: "pt" },
  { name: "place_call ohne Sprache", meta: {}, erwartet: "en" },
];

for (const fall of FAELLE) {
  test(`Kriterium 6 (${fall.name}): die Karte schickt bei get_call_status, beim ersten get_call_result und bei der Wiederholung language ${fall.erwartet} mit`, () => {
    const karte = karteImBrowser();
    karte.placeCallErgebnis(fall.meta);
    ablaufBisZurWiederholung(karte, fall.meta);

    const erwartet = { call_id: CALL_ID, language: fall.erwartet };
    assert.deepEqual(karte.argumente("get_call_status"), [erwartet], `get_call_status fragt mit der Sprache ${fall.erwartet} von place_call nach`);
    assert.deepEqual(
      karte.argumente("get_call_result"),
      [erwartet, erwartet],
      `erster Abruf und Wiederholung von get_call_result fragen mit der Sprache ${fall.erwartet} nach`,
    );
  });
}

test("Kriterium 6: die Karte eines es-Anrufs fragt mit es nach und bleibt spanisch, auch wenn der Host de-DE meldet", () => {
  const karte = karteImBrowser();
  karte.hostMeldet("de-DE");
  karte.placeCallErgebnis({ "hermes/locale": "es" });
  karte.hostMeldet("de-DE");
  ablaufBisZurWiederholung(karte, { "hermes/locale": "es" });

  const sprachen = [...karte.argumente("get_call_status"), ...karte.argumente("get_call_result")].map((argumente) => argumente.language);
  assert.deepEqual(sprachen, ["es", "es", "es"], "jede Nachfrage nennt es, die Oberflaeche des Hosts wirkt nicht");
  assert.equal(karte.documentElement.lang, "es", "die Karte bleibt nach den Abrufen spanisch");
});

test("Kriterium 6: eine Antwort ohne Sprach-Meta laesst die Karte bei ihrer Sprache, die naechste Nachfrage nennt sie weiter", () => {
  const karte = karteImBrowser();
  karte.placeCallErgebnis({ "hermes/locale": "fr" });
  ablaufBisZurWiederholung(karte, {});

  const sprachen = [...karte.argumente("get_call_status"), ...karte.argumente("get_call_result")].map((argumente) => argumente.language);
  assert.deepEqual(sprachen, ["fr", "fr", "fr"], "jede Nachfrage nennt fr");
});
