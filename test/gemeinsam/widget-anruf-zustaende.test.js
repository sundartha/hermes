import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { zeilenIm } from "../helpers/anrufkarte-ergebniszeile.js";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const ANRUF = (await ausgelieferteWidgets()).call;
const WIDGET_SCHLUESSEL = schluesselbestandAus(ANRUF);
const ERGEBNIS = "ui/notifications/tool-result";

const UEBERSCHRIFT = {
  dialing: ["Hermes is calling.", ""],
  in_progress: ["Hermes is on the call.", ""],
  completed: ["The call has ended.", ""],
  failed: ["Nobody picked up.", ""],
  cancelled: ["The call was", "cancelled."],
};

function knoten() {
  const beimKlick = [];
  return {
    className: "",
    style: {},
    attribute: {},
    text: "",
    get textContent() {
      return this.text;
    },
    set textContent(wert) {
      this.text = wert;
    },
    setAttribute(name, wert) {
      this.attribute[name] = wert;
    },
    removeAttribute(name) {
      delete this.attribute[name];
    },
    addEventListener(art, fn) {
      if (art === "click") beimKlick.push(fn);
    },
    click: () => beimKlick.forEach((fn) => fn()),
    kinder: [],
    get children() {
      return this.kinder;
    },
    get firstChild() {
      return this.kinder[0] ?? null;
    },
    appendChild(kind) {
      this.kinder.push(kind);
    },
    removeChild(kind) {
      this.kinder.splice(this.kinder.indexOf(kind), 1);
    },
  };
}

function textAus(el) {
  const teile = [el.text, ...el.kinder.map(textAus)];
  return teile.filter(Boolean).join(" ");
}

function karte() {
  const knoten_je_wahl = new Map();
  const hole = (sel) => {
    if (!knoten_je_wahl.has(sel)) knoten_je_wahl.set(sel, knoten());
    return knoten_je_wahl.get(sel);
  };
  hole(".w").className = "w";
  const hoerer = [];
  const gesendet = [];
  const fenster = {
    document: { createElement: knoten, querySelector: hole, querySelectorAll: () => [], documentElement: { lang: "" } },
    addEventListener: (art, f) => hoerer.push({ art, f }),
    parent: { postMessage: (nachricht) => gesendet.push(nachricht.params) },
    __hermesUiReady: true,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };
  fenster.window = fenster;
  vm.runInContext(kartenSkript(ANRUF), vm.createContext(fenster));
  const schicke = (inhalt) => hoerer.filter((h) => h.art === "message").forEach((h) => h.f({ data: { method: ERGEBNIS, params: { structuredContent: { call_id: "c1", ...inhalt } } } }));
  const zeile = (name) => (hole(`[data-row="${name}"]`).style.display === "" ? "sichtbar" : "versteckt");
  const fach = () => zeilenIm(hole("[data-fach]"));
  return { hole, schicke, zeile, fach, gesendet };
}

test("widget-anruf K4: jeder der fünf Status hat seine eigene Überschrift, nur der Abbruch trägt ein hervorgehobenes Wort", () => {
  for (const [status, [satz, betont]] of Object.entries(UEBERSCHRIFT)) {
    const s = karte();
    s.schicke({ status });
    assert.equal(s.hole("[data-hud-phase]").text, satz, status);
    assert.equal(s.hole("[data-hud-em]").text, betont, status);
    assert.equal(s.hole("[data-hud-phase]").attribute["data-i18n"], satz, status);
    assert.equal(s.hole("[data-hud-em]").attribute["data-i18n"] ?? "", betont, status);
  }
});

test("widget-anruf K4: das hervorgehobene Wort nach einem Abbruch wird in jede Sprache übersetzt", () => {
  assert.ok(WIDGET_SCHLUESSEL.includes("cancelled."), "„cancelled.“ fehlt im Bestand der zu übersetzenden Texte");
});

test("widget-anruf K4: nach Fehlschlag und Abbruch steht der Grund im Fach, nach Abbruch ohne Grundwort steht Abgebrochen", () => {
  const s = karte();
  s.schicke({ status: "failed", failure_reason: "busy" });
  assert.deepEqual(s.fach(), ["Reason", "Busy"]);
  s.schicke({ status: "cancelled", failure_reason: null });
  assert.deepEqual(s.fach(), ["Reason", "Cancelled"]);
  s.schicke({ status: "cancelled", failure_reason: "canceled" });
  assert.deepEqual(s.fach(), ["Reason", "Cancelled"]);
});

const nachAufklappen = (s) => {
  s.hole("[data-steps-toggle]").click();
  return { sichtbar: s.zeile("next_steps"), text: textAus(s.hole("[data-next-steps]")) };
};

test("widget-anruf K4: nach einem Fehlschlag holt die Karte das Ergebnis und zeigt Zusammenfassung und nächste Schritte", () => {
  const s = karte();
  s.schicke({ status: "failed", failure_reason: "no-answer" });
  assert.deepEqual(s.gesendet.map((p) => p.name), ["get_call_result"]);
  s.schicke({ result_summary: "Nobody answered.", result_pending: false, outcome: "Not reached", next_steps: [{ who: "assistant", what: "Try again later.", until: null }] });
  assert.deepEqual(s.fach(), ["Nobody answered."]);
  assert.deepEqual(nachAufklappen(s), { sichtbar: "sichtbar", text: "Try again later. Your assistant" });
});

test("widget-anruf K4: nach einem erfolgreichen Anruf holt die Karte das Ergebnis und zeigt Zusammenfassung und nächste Schritte", () => {
  const s = karte();
  s.schicke({ status: "completed" });
  assert.deepEqual(s.gesendet.map((p) => p.name), ["get_call_result"]);
  s.schicke({ result_summary: "Booked. The hairdresser expects you on Monday at 10.", result_pending: false, outcome: "Booked", next_steps: [{ who: "customer", what: "Add it to the calendar.", until: null }] });
  assert.deepEqual(s.fach(), ["Booked. The hairdresser expects you on Monday at 10."]);
  assert.deepEqual(nachAufklappen(s), { sichtbar: "sichtbar", text: "Add it to the calendar. You" });
});

test("widget-anruf K4: nach einem Abbruch holt die Karte das Ergebnis", () => {
  const s = karte();
  s.schicke({ status: "cancelled" });
  assert.deepEqual(s.gesendet.map((p) => p.name), ["get_call_result"]);
});
