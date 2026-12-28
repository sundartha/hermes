import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const WIDGET = (await ausgelieferteWidgets()).call;
const WIDGET_SCHLUESSEL = schluesselbestandAus(WIDGET);
const ERGEBNIS = "ui/notifications/tool-result";
const ZEILE = '[data-row="next_steps"]';
const LISTE = "[data-next-steps]";
const KNOPF = "[data-steps-toggle]";
const KEINE_SCHRITTE = "[data-no-steps]";
const FORMAT = { dateStyle: "medium", timeStyle: "short" };

function element() {
  const attrs = {};
  const kinder = [];
  const beimKlick = [];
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
    addEventListener: (art, fn) => {
      if (art === "click") beimKlick.push(fn);
    },
    click: () => beimKlick.forEach((fn) => fn()),
  };
}

function karte(sprache = "en") {
  const elemente = new Map();
  const hole = (sel) => {
    if (!elemente.has(sel)) elemente.set(sel, element());
    return elemente.get(sel);
  };
  const hoerer = [];
  const sandbox = {
    __hermesUiReady: true,
    parent: { postMessage() {} },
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
  vm.runInContext(kartenSkript(WIDGET), sandbox);
  hole('[data-mcp="call_id"]').textContent = "c1";
  const meta = anrufMeta(sprache);
  const melde = (inhalt) => hoerer.forEach((h) => h({ data: { method: ERGEBNIS, params: { _meta: meta, structuredContent: { call_id: "c1", ...inhalt } } } }));
  melde({ status: "completed" });
  const schicke = (inhalt) => melde({ result_summary: "Termin gebucht.", result_pending: false, no_next_steps: false, ...inhalt });
  const schalteUm = () => hole(KNOPF).click();
  const sichtbar = () => hole(ZEILE).style.display === "";
  const steht = (sel) => hole(sel).style.display !== "none" && hole(sel).textContent !== "";
  const texte = (el) => (el.kinder.length > 0 ? el.kinder.flatMap(texte) : [el.textContent]);
  const zeilen = () => hole(LISTE).kinder.map(texte);
  return { schicke, schalteUm, sichtbar, steht, zeilen, hole };
}

const UHRZEIT = "2026-11-20T14:00";
const mitUhrzeit = (sprache) => new Date(UHRZEIT).toLocaleString(sprache, FORMAT);
const nurDatum = (sprache) => new Date(2026, 10, 20).toLocaleDateString(sprache, { dateStyle: "medium" });

for (const { sprache, who, until, erwartet } of [
  { sprache: "de", who: "assistant", until: UHRZEIT, erwartet: ["Tisch bestätigen", "Dein Assistent", mitUhrzeit("de")] },
  { sprache: "de", who: "customer", until: "2026-11-20", erwartet: ["Tisch bestätigen", "Du", nurDatum("de")] },
  { sprache: "de", who: "counterparty", until: null, erwartet: ["Tisch bestätigen", "Gegenüber"] },
  { sprache: "de", who: null, until: "2026-11-20", erwartet: ["Tisch bestätigen", nurDatum("de")] },
  { sprache: "de", who: null, until: null, erwartet: ["Tisch bestätigen"] },
  { sprache: "de", who: "toString", until: null, erwartet: ["Tisch bestätigen"] },
  { sprache: "en", who: "assistant", until: "bald", erwartet: ["Tisch bestätigen", "Your assistant", "bald"] },
  { sprache: "en", who: "customer", until: null, erwartet: ["Tisch bestätigen", "You"] },
  { sprache: "en", who: "counterparty", until: null, erwartet: ["Tisch bestätigen", "Other party"] },
  { sprache: "fr", who: "customer", until: UHRZEIT, erwartet: ["Tisch bestätigen", "Vous", mitUhrzeit("fr")] },
  { sprache: "de-AT", who: "customer", until: UHRZEIT, erwartet: ["Tisch bestätigen", "Du", mitUhrzeit("de")] },
  { sprache: "zh-yue", who: null, until: UHRZEIT, erwartet: ["Tisch bestätigen", mitUhrzeit("zh")] },
  { sprache: "zh-yue", who: null, until: "2026-11-20", erwartet: ["Tisch bestätigen", nurDatum("zh")] },
])
  test(`Nächster Schritt auf der Anrufkarte (${sprache}) mit who ${who} und until ${until}: zuerst der Text, dann wer und bis wann, soweit bekannt`, () => {
    const s = karte(sprache);
    s.schicke({ next_steps: [{ who, what: "Tisch bestätigen", until }] });
    s.schalteUm();
    assert.equal(s.sichtbar(), true);
    assert.deepEqual(s.zeilen(), [erwartet]);
  });

test("Fünf nächste Schritte erscheinen alle und in der gelieferten Reihenfolge", () => {
  const s = karte("en");
  s.schicke({ next_steps: ["A", "B", "C", "D", "E"].map((what) => ({ who: null, what, until: null })) });
  s.schalteUm();
  assert.deepEqual(s.zeilen(), [["A"], ["B"], ["C"], ["D"], ["E"]]);
});

for (const [sprache, erwartet] of Object.entries({ de: "Keine nächsten Schritte", en: "No next steps", fr: "Aucune prochaine étape" }))
  test(`Bleibt nach der Auswertung nichts zu tun, steht unten rechts (${sprache}) ausdrücklich „${erwartet}“, ohne Knopf und ohne den Block „Nächste Schritte“`, () => {
    const s = karte(sprache);
    s.schicke({ next_steps: [], no_next_steps: true });
    assert.equal(s.hole(KEINE_SCHRITTE).textContent, erwartet);
    assert.equal(s.steht(KNOPF), false);
    assert.equal(s.sichtbar(), false);
  });

for (const { fall, inhalt } of [
  { fall: "noch ausgewertet wird", inhalt: { result_summary: null, result_pending: true, next_steps: [], no_next_steps: false } },
  { fall: "keine Auswertung möglich war", inhalt: { result_summary: null, next_steps: [], no_next_steps: false } },
  { fall: "die Schritte in der Antwort fehlen", inhalt: {} },
  { fall: "statt der Schritte ein Text kommt", inhalt: { next_steps: "kein Array" } },
  { fall: "statt der Schritte null kommt", inhalt: { next_steps: null } },
])
  test(`Block und Knopf „Nächste Schritte“ fehlen, wenn ${fall}`, () => {
    const s = karte("en");
    s.schicke(inhalt);
    assert.equal(s.hole(ZEILE).style.display, "none");
    assert.equal(s.steht(KNOPF), false);
    assert.equal(s.steht(KEINE_SCHRITTE), false);
  });

test("Kommt ein weiteres Ergebnis an, ersetzt es die Schritte des vorigen, nichts steht doppelt da", () => {
  const s = karte("en");
  s.schicke({ next_steps: [{ who: null, what: "A", until: null }] });
  s.schalteUm();
  s.schicke({ next_steps: [{ who: null, what: "B", until: null }, { who: null, what: "C", until: null }] });
  assert.deepEqual(s.zeilen(), [["B"], ["C"]]);
});

test("Schritte ohne lesbaren Text erscheinen nicht, bleibt keiner übrig, fehlt der Block", () => {
  const s = karte("en");
  s.schicke({ next_steps: [null, { who: "customer" }, { who: "customer", what: "  ", until: null }, "x", { who: null, what: "Echt", until: null }] });
  s.schalteUm();
  assert.deepEqual(s.zeilen(), [["Echt"]]);
  s.schicke({ next_steps: [null, { who: "customer", what: "" }] });
  assert.equal(s.hole(ZEILE).style.display, "none");
});

test("widget-naechste-schritte K5: der Abschnitt trägt den Titel „Next steps“, eine eigene Zeile für einen einzelnen Schritt gibt es nicht", () => {
  assert.match(WIDGET, /<div class="chat-titel" data-i18n="Next steps">Next steps<\/div>/);
  assert.ok(WIDGET_SCHLUESSEL.includes("Next steps"), "der Titel steht im englischen Schluesselbestand");
  assert.ok(!WIDGET.includes('data-row="next_step"'), "die Zeile „Nächster Schritt“ ist weg");
  assert.ok(!WIDGET_SCHLUESSEL.includes("Next step"), "ihre Beschriftung wird nicht mehr übersetzt");
});

test("widget-naechste-schritte: der Abschnitt ist im Markup zunächst verborgen und bricht lange Texte um", () => {
  assert.match(WIDGET, /<div class="chatblock" data-row="next_steps" style="display:none">/);
  assert.match(WIDGET, /\.schritt\{[^}]*overflow-wrap:anywhere/);
  assert.match(WIDGET, /\.schritt\{[^}]*min-width:0/);
});

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 180000 };
const LANGES_WORT = "Haftpflichtversicherungsvertragsänderungsbestätigung";
const LANGER_TEXT = `${LANGES_WORT} ${LANGES_WORT.repeat(4)}`;

const fertigerAnruf = (breite, ergebnis) => ({
  html: WIDGET,
  breite,
  bewegung: "reduce",
  werkzeugergebnis: { _meta: anrufMeta("de"), structuredContent: { call_id: "c1", status: "completed", failure_reason: null, duration_s: 5, last_transcript_lines: [] } },
  antworten: {
    get_call_result: {
      _meta: anrufMeta("de"),
      structuredContent: { call_id: "c1", result_pending: false, reached: "mailbox", counterparty_answer: null, no_next_steps: false, ...ergebnis },
    },
  },
});

const MESSUNG = `(doc) => {
  const karte = doc.querySelector(".w").getBoundingClientRect();
  const inhalt = doc.querySelector(".inhalt");
  const texte = [...inhalt.querySelectorAll("*")].filter((el) => el.checkVisibility() && el.textContent.trim() !== "");
  return {
    text: inhalt.innerText.replace(/\\s+/g, " "),
    ragtHeraus: texte.filter((el) => el.getBoundingClientRect().right > karte.right + 0.5 || el.scrollWidth > el.clientWidth + 1 && doc.defaultView.getComputedStyle(el).display !== "inline").map((el) => el.textContent.slice(0, 40)),
    seiteZuBreit: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
    fremdeElemente: inhalt.querySelectorAll("b, i, img").length,
  };
}`;
const SCHRITTE_OFFEN = `(doc) => {
  const knopf = doc.querySelector(".fuss button[aria-expanded]");
  if (!knopf) throw new Error("Unten rechts steht kein Knopf für die nächsten Schritte");
  knopf.click();
  return (${MESSUNG})(doc);
}`;

for (const { was, messung, texte } of [
  { was: "Ergebnis", messung: MESSUNG, texte: [LANGER_TEXT, "<img src=x>"] },
  { was: "nächsten Schritten", messung: SCHRITTE_OFFEN, texte: [LANGER_TEXT, "<b>fett</b>", "<i>bald</i>", "Dein Assistent", "Du", "Gegenüber"] },
])
  test(`Bei 320 und 420 px Breite brechen lange Texte in ${was} um, nichts ragt heraus und HTML bleibt Text`, OPTIONS, async () => {
    const schritte = [
      ...["assistant", "customer", "counterparty", null].map((who) => ({ who, what: LANGER_TEXT, until: "2026-11-20T14:00" })),
      { who: "customer", what: "<b>fett</b>", until: "<i>bald</i>" },
    ];
    const faelle = [320, 420].map((breite) => fertigerAnruf(breite, { result_summary: `${LANGER_TEXT} <img src=x>`, next_steps: schritte }));
    for (const { text, ...karte } of await zeigeKarten(chrome, faelle, messung)) {
      assert.deepEqual(karte, { ragtHeraus: [], seiteZuBreit: false, fremdeElemente: 0 });
      assert.deepEqual(texte.filter((erwartet) => !text.includes(erwartet)), [], `Auf der Karte steht: ${text}`);
    }
  });
