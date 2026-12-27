import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const ANRUF = (await ausgelieferteWidgets()).call;
const WIDGET_SCHLUESSEL = schluesselbestandAus(ANRUF);
const ERGEBNIS = "ui/notifications/tool-result";

const UEBERSCHRIFT = {
  dialing: ["Hermes is calling.", ""],
  in_progress: ["Hermes is on the call.", ""],
  completed: ["The call is done.", ""],
  failed: ["Nobody picked up.", ""],
  cancelled: ["The call was", "cancelled."],
};

function knoten() {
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
    addEventListener() {},
    kinder: [],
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
  return { hole, schicke, zeile, gesendet };
}

test("widget-anruf K4: jeder der fünf Status hat seine eigene Überschrift, nur der Abbruch trägt ein hervorgehobenes Wort", () => {
  const s = karte();
  for (const [status, [satz, betont]] of Object.entries(UEBERSCHRIFT)) {
    s.schicke({ status });
    assert.equal(s.hole("[data-hud-phase]").text, satz, status);
    assert.equal(s.hole("[data-hud-em]").text, betont, status);
    assert.equal(s.hole("[data-hud-phase]").attribute["data-i18n"], satz, status);
  }
  assert.equal(s.hole("[data-hud-em]").attribute["data-i18n"], "cancelled.");
  s.schicke({ status: "in_progress" });
  assert.equal(s.hole("[data-hud-em]").attribute["data-i18n"], undefined);
});

test("widget-anruf K4: vor dem ersten Ereignis steht im Markup die Wähl-Überschrift mit leerem Hervorhebungsplatz", () => {
  assert.match(ANRUF, /<h1 class="rise"><span data-hud-phase data-i18n="Hermes is calling\.">Hermes is calling\.<\/span> <em data-hud-em><\/em><\/h1>/);
  assert.match(ANRUF, /\.w h1 em:empty\{display:none\}/);
});

test("widget-anruf K4: die Überschriften stehen im englischen Schlüsselbestand und werden je Sprache mitgeliefert", () => {
  const teile = Object.values(UEBERSCHRIFT).flat().filter((teil) => teil !== "");
  for (const englisch of teile) assert.ok(WIDGET_SCHLUESSEL.includes(englisch), englisch);
});

test("widget-anruf K4: Zeilen je Zustand, bei Fehlschlag und Abbruch der Grund, nach Abbruch ohne Grundwort steht Abgebrochen", () => {
  const s = karte();
  s.schicke({ status: "in_progress" });
  assert.deepEqual(["lines", "failure", "outcome", "summary", "objective"].map((z) => s.zeile(z)), ["sichtbar", "versteckt", "versteckt", "versteckt", "versteckt"]);
  s.schicke({ status: "failed", failure_reason: "no-answer" });
  assert.deepEqual(["lines", "failure"].map((z) => s.zeile(z)), ["versteckt", "sichtbar"]);
  assert.equal(s.hole("[data-failure-display]").text, "No answer");
  s.schicke({ status: "cancelled", failure_reason: null });
  assert.equal(s.zeile("failure"), "sichtbar");
  assert.equal(s.hole("[data-failure-display]").text, "Cancelled");
  assert.equal(s.hole("[data-failure-display]").attribute["data-i18n"], "Cancelled");
  s.schicke({ status: "cancelled", failure_reason: "canceled" });
  assert.equal(s.hole("[data-failure-display]").text, "Cancelled");
});

test("widget-anruf K4: nach Fehlschlag, Erfolg und Abbruch wird das Ergebnis geholt, Zusammenfassung und nächste Schritte stehen auf der Karte", () => {
  const s = karte();
  s.schicke({ status: "failed", failure_reason: "no-answer" });
  assert.deepEqual(s.gesendet.map((p) => p.name), ["get_call_result"]);
  s.schicke({ result_summary: "Nobody answered.", outcome: "Not reached", next_steps: [{ who: "assistant", what: "Try again later.", until: null }] });
  assert.equal(s.zeile("summary"), "sichtbar");
  assert.equal(s.hole('[data-mcp="result_summary"]').text, "Nobody answered.");
  assert.equal(s.zeile("next_steps"), "sichtbar");
  assert.equal(s.zeile("outcome"), "versteckt");
  assert.equal(textAus(s.hole("[data-next-steps]")), "Try again later.");
  const t = karte();
  t.schicke({ status: "completed" });
  t.schicke({ result_summary: "Booked. The hairdresser expects you on Monday at 10.", outcome: "Booked", next_steps: [{ who: "customer", what: "Add it to the calendar.", until: null }] });
  assert.equal(t.zeile("summary"), "sichtbar");
  assert.equal(t.hole('[data-mcp="result_summary"]').text, "Booked. The hairdresser expects you on Monday at 10.");
  assert.equal(t.zeile("next_steps"), "sichtbar");
  assert.equal(textAus(t.hole("[data-next-steps]")), "Add it to the calendar.");
  const u = karte();
  u.schicke({ status: "cancelled" });
  assert.deepEqual(u.gesendet.map((p) => p.name), ["get_call_result"]);
});

