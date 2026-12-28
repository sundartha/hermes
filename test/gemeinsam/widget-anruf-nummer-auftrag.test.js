import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { kartenKnoten, zeilenIm } from "../helpers/anrufkarte-ergebniszeile.js";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const ANRUF = (await ausgelieferteWidgets()).call;
const WIDGET_SCHLUESSEL = schluesselbestandAus(ANRUF);
const ERGEBNIS = "ui/notifications/tool-result";
const NUMMER = "+492115550142";
const ANZEIGE = "+49 211 555 01 42";
const AUFTRAG = "Ich möchte einen Haarschnitt für Donnerstagvormittag buchen.";

function karte() {
  const knoten_je_wahl = new Map();
  const hole = (sel) => {
    if (!knoten_je_wahl.has(sel)) knoten_je_wahl.set(sel, kartenKnoten());
    return knoten_je_wahl.get(sel);
  };
  hole(".w").className = "w";
  const hoerer = [];
  const gesendet = [];
  const fenster = {
    document: { createElement: kartenKnoten, querySelector: hole, querySelectorAll: () => [], documentElement: { lang: "" } },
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
  const fach = () => zeilenIm(hole("[data-fach]"));
  return { hole, schicke, fach, gesendet };
}

test("widget-anruf-nummer-auftrag K2: im Zustand Wählt zeigt das Fach den Auftrag mit seiner Beschriftung und der Fuß die Nummer", () => {
  const s = karte();
  assert.deepEqual(s.fach(), []);
  s.schicke({ status: "dialing", to: NUMMER, objective: AUFTRAG });
  assert.deepEqual(s.fach(), ["Assignment", AUFTRAG]);
  assert.equal(s.hole("[data-number-display]").textContent, ANZEIGE);
  assert.equal(s.hole("[data-cancel]").style.display, "");
});

test("widget-anruf-nummer-auftrag K2: die Antwort von place_call mit result_summary null füllt Auftrag und Nummer ebenfalls", () => {
  const s = karte();
  s.schicke({ status: "dialing", result_summary: null, to: NUMMER, objective: AUFTRAG });
  assert.deepEqual(s.fach(), ["Assignment", AUFTRAG]);
  assert.equal(s.hole("[data-number-display]").textContent, ANZEIGE);
});

test("widget-anruf-nummer-auftrag K2: im Endzustand bleibt die Nummer im Fuß, der Abbrechen-Knopf ist weg", () => {
  const s = karte();
  s.schicke({ status: "dialing", to: NUMMER, objective: AUFTRAG });
  s.schicke({ status: "completed", to: NUMMER, objective: AUFTRAG });
  assert.equal(s.hole("[data-number-display]").textContent, ANZEIGE);
  assert.equal(s.hole("[data-cancel]").style.display, "none");
});

test("widget-anruf-nummer-auftrag K2: ohne Angaben bleibt das Fach leer, ohne Platzhalter", () => {
  const s = karte();
  s.schicke({ status: "dialing", to: null, objective: null });
  assert.deepEqual(s.fach(), []);
  assert.equal(s.hole("[data-number-display]").textContent, "");
  s.schicke({ status: "in_progress", to: "", objective: "   " });
  assert.deepEqual(s.fach(), []);
  assert.equal(s.hole("[data-number-display]").textContent, "");
});

test("widget-anruf-nummer-auftrag K2: die Beschriftung Auftrag gibt es in jeder Sprache", () => {
  assert.ok(WIDGET_SCHLUESSEL.includes("Assignment"), "die Beschriftung Assignment steht im englischen Schluesselbestand und wird je Sprache mitgeliefert");
});

test("widget-anruf-nummer-auftrag K2: die Nummer ist wie in den anderen Karten nach Landesvorwahl, Dreier- und Zweiergruppen gegliedert, Unbekanntes bleibt stehen", () => {
  const faelle = [
    ["+492115550142", "+49 211 555 01 42"],
    ["+4921155", "+4921155"],
    ["+492115555", "+49 211 55 55"],
    ["+49211555", "+49 211 555"],
    ["+14155550142", "+1 415 555 01 42"],
    ["x+492115550142", "x+492115550142"],
    ["+492115550142x", "+492115550142x"],
    ["+49 211 5550142", "+49 211 5550142"],
  ];
  for (const [eingabe, erwartet] of faelle) {
    const s = karte();
    s.schicke({ status: "dialing", to: eingabe });
    assert.equal(s.hole("[data-number-display]").textContent, erwartet, eingabe);
  }
});
