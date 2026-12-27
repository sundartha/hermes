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
const FORMAT = { dateStyle: "medium", timeStyle: "short" };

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
  const sichtbar = () => hole(ZEILE).style.display === "";
  const texte = (el) => (el.kinder.length > 0 ? el.kinder.flatMap(texte) : [el.textContent]);
  const zeilen = () => hole(LISTE).kinder.map(texte);
  return { schicke, sichtbar, zeilen, hole };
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
    assert.equal(s.sichtbar(), true);
    assert.deepEqual(s.zeilen(), [erwartet]);
  });

test("Fünf nächste Schritte erscheinen alle und in der gelieferten Reihenfolge", () => {
  const s = karte("en");
  s.schicke({ next_steps: ["A", "B", "C", "D", "E"].map((what) => ({ who: null, what, until: null })) });
  assert.deepEqual(s.zeilen(), [["A"], ["B"], ["C"], ["D"], ["E"]]);
});

for (const [sprache, erwartet] of Object.entries({ de: "Keine nächsten Schritte", en: "No next steps", fr: "Aucune prochaine étape" }))
  test(`Bleibt nach der Auswertung nichts zu tun, steht im Block „Nächste Schritte“ (${sprache}) ausdrücklich „${erwartet}“`, () => {
    const s = karte(sprache);
    s.schicke({ next_steps: [], no_next_steps: true });
    assert.equal(s.sichtbar(), true);
    assert.deepEqual(s.zeilen(), [[erwartet]]);
  });

for (const { fall, inhalt } of [
  { fall: "noch ausgewertet wird", inhalt: { result_summary: null, result_pending: true, next_steps: [], no_next_steps: false } },
  { fall: "keine Auswertung möglich war", inhalt: { result_summary: null, next_steps: [], no_next_steps: false } },
  { fall: "die Schritte in der Antwort fehlen", inhalt: {} },
  { fall: "statt der Schritte ein Text kommt", inhalt: { next_steps: "kein Array" } },
  { fall: "statt der Schritte null kommt", inhalt: { next_steps: null } },
])
  test(`Der Block „Nächste Schritte“ fehlt, wenn ${fall}`, () => {
    const s = karte("en");
    s.schicke(inhalt);
    assert.equal(s.hole(ZEILE).style.display, "none");
    assert.deepEqual(s.zeilen(), []);
  });

test("Kommt ein weiteres Ergebnis an, ersetzt es die Schritte des vorigen, nichts steht doppelt da", () => {
  const s = karte("en");
  s.schicke({ next_steps: [{ who: null, what: "A", until: null }] });
  s.schicke({ next_steps: [{ who: null, what: "B", until: null }, { who: null, what: "C", until: null }] });
  assert.deepEqual(s.zeilen(), [["B"], ["C"]]);
  s.schicke({ next_steps: [], no_next_steps: true });
  assert.deepEqual(s.zeilen(), [["No next steps"]]);
  s.schicke({ next_steps: [{ who: null, what: "D", until: null }] });
  assert.deepEqual(s.zeilen(), [["D"]]);
});

test("Schritte ohne lesbaren Text erscheinen nicht, bleibt keiner übrig, fehlt der Block", () => {
  const s = karte("en");
  s.schicke({ next_steps: [null, { who: "customer" }, { who: "customer", what: "  ", until: null }, "x", { who: null, what: "Echt", until: null }] });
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
  const bloecke = [...inhalt.children].filter((el) => el.checkVisibility() && el.textContent.trim() !== "");
  const oberkanten = [doc.querySelector("[data-hud-phase]"), ...bloecke].map((el) => el.getBoundingClientRect().top);
  const texte = [...inhalt.querySelectorAll("*")].filter((el) => el.checkVisibility() && el.textContent.trim() !== "");
  return {
    kopf: doc.querySelector("[data-hud-phase]").textContent,
    bloecke: bloecke.map((el) => el.innerText.split("\\n").map((zeile) => zeile.trim()).filter(Boolean)),
    vonObenNachUnten: oberkanten.every((oben, i) => i === 0 || oben > oberkanten[i - 1]),
    ragtHeraus: texte.filter((el) => el.getBoundingClientRect().right > karte.right + 0.5 || el.scrollWidth > el.clientWidth + 1 && doc.defaultView.getComputedStyle(el).display !== "inline").map((el) => el.textContent.slice(0, 40)),
    seiteZuBreit: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
    hoehe: karte.height,
    fremdeElemente: inhalt.querySelectorAll("b, i, img").length,
  };
}`;

test("Nach einem Anruf stehen Kopf, Erreicht, Ergebnis und Nächste Schritte in dieser Reihenfolge untereinander, wer und bis wann unter dem Text des Schritts", OPTIONS, async () => {
  const schritte = [{ who: "assistant", what: "Morgen noch einmal anrufen", until: "2026-11-20" }];
  const [karte] = await zeigeKarten(chrome, [fertigerAnruf(420, { result_summary: "Nachricht hinterlassen.", next_steps: schritte })], MESSUNG);
  assert.equal(karte.kopf, "Der Anruf ist beendet.");
  assert.deepEqual(karte.bloecke.slice(0, 2), [["Erreicht", "Nur eine Mailbox"], ["Ergebnis", "Nachricht hinterlassen."]]);
  const [titel, text, ...werUndBisWann] = karte.bloecke[2];
  assert.deepEqual([titel, text], ["Nächste Schritte", "Morgen noch einmal anrufen"]);
  assert.match(werUndBisWann.join(" "), /Dein Assistent.*20\.11\.2026/);
  assert.equal(karte.bloecke.length, 3);
  assert.equal(karte.vonObenNachUnten, true);
});

const AUSSEHEN_DES_SCHRITTS = `(doc) => {
  const block = doc.querySelector("[data-next-steps]");
  const text = doc.createTreeWalker(block, 4).nextNode();
  if (!text) return null;
  const bereich = doc.createRange();
  bereich.selectNodeContents(text);
  return {
    text: text.data,
    linkerRand: bereich.getBoundingClientRect().left,
    schriftgroesse: doc.defaultView.getComputedStyle(text.parentElement).fontSize,
    zeilenhoehe: block.getBoundingClientRect().height,
  };
}`;

test("„Keine nächsten Schritte“ sieht auf der Karte aus wie sonst ein Schritt: gleicher linker Rand, gleiche Schriftgröße, gleiche Zeilenhöhe", OPTIONS, async () => {
  const gelieferterSchritt = { who: null, what: "Keine nächsten Schritte", until: null };
  const [schritt, keine] = await zeigeKarten(
    chrome,
    [fertigerAnruf(420, { result_summary: "Termin gebucht.", next_steps: [gelieferterSchritt] }), fertigerAnruf(420, { result_summary: "Termin gebucht.", next_steps: [], no_next_steps: true })],
    AUSSEHEN_DES_SCHRITTS,
  );
  assert.equal(keine?.text, "Keine nächsten Schritte");
  assert.deepEqual(keine, schritt);
});

test("Bei 320 und 420 px Breite brechen lange Texte um, nichts ragt heraus, HTML bleibt Text und die Karte bleibt höchstens 760 px hoch", OPTIONS, async () => {
  const schritte = [
    ...["assistant", "customer", "counterparty", null].map((who) => ({ who, what: LANGER_TEXT, until: "2026-11-20T14:00" })),
    { who: "customer", what: "<b>fett</b>", until: "<i>bald</i>" },
  ];
  const faelle = [320, 420].map((breite) => fertigerAnruf(breite, { result_summary: `${LANGER_TEXT} <img src=x>`, next_steps: schritte }));
  for (const karte of await zeigeKarten(chrome, faelle, MESSUNG)) {
    assert.deepEqual(karte.ragtHeraus, []);
    assert.equal(karte.seiteZuBreit, false);
    assert.ok(karte.hoehe <= 760, `Höhe ${karte.hoehe} px`);
    assert.equal(karte.fremdeElemente, 0);
    const alles = karte.bloecke.flat().join(" ");
    for (const text of ["<b>fett</b>", "<i>bald</i>", "<img src=x>", "Dein Assistent", "Du", "Gegenüber"]) assert.ok(alles.includes(text), `„${text}“ steht auf der Karte`);
  }
});
