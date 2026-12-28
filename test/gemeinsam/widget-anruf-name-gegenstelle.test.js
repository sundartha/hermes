import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { kartenKnoten } from "../helpers/anrufkarte-ergebniszeile.js";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const ANRUF = (await ausgelieferteWidgets()).call;
const ERGEBNIS = "ui/notifications/tool-result";

function karte(sprache) {
  const knoten_je_wahl = new Map();
  const hole = (sel) => {
    if (!knoten_je_wahl.has(sel)) knoten_je_wahl.set(sel, kartenKnoten());
    return knoten_je_wahl.get(sel);
  };
  hole(".w").className = "w";
  const hoerer = [];
  const fenster = {
    document: {
      createElement: kartenKnoten,
      querySelector: hole,
      querySelectorAll: (sel) => (sel === "[data-i18n]" ? [...knoten_je_wahl.values()].filter((k) => k.getAttribute("data-i18n") !== null) : []),
      documentElement: { lang: "" },
    },
    addEventListener: (art, f) => hoerer.push({ art, f }),
    parent: { postMessage() {} },
    __hermesUiReady: true,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };
  fenster.window = fenster;
  vm.runInContext(kartenSkript(ANRUF), vm.createContext(fenster));
  const schicke = (inhalt) => hoerer.filter((h) => h.art === "message").forEach((h) => h.f({ data: { method: ERGEBNIS, params: { _meta: anrufMeta(sprache), structuredContent: { call_id: "c1", ...inhalt } } } }));
  const kopf = () => hole("[data-hud-phase]").textContent;
  return { schicke, kopf, hole };
}

test("widget-anruf-name-gegenstelle K3: mit Namen lautet der Kopf Hermes ruft Salon Mia an, am Ende Der Anruf bei Salon Mia ist beendet, und steht das Ergebnis fest, Hermes war bei Salon Mia", () => {
  const s = karte("de");
  s.schicke({ status: "dialing", recipient_name: "Salon Mia" });
  assert.equal(s.kopf(), "Hermes ruft Salon Mia an.");
  s.schicke({ status: "completed" });
  assert.equal(s.kopf(), "Der Anruf bei Salon Mia ist beendet.");
  s.schicke({ result_summary: "Termin gebucht.", result_pending: false, reached: "person" });
  assert.equal(s.kopf(), "Hermes war bei Salon Mia.");
});

test("widget-anruf-name-gegenstelle K3: ohne Namen bleibt der Kopf Hermes ruft an und Der Anruf ist beendet", () => {
  const s = karte("de");
  s.schicke({ status: "dialing", recipient_name: null });
  assert.equal(s.kopf(), "Hermes ruft an.");
  assert.equal(s.hole("[data-hud-phase]").getAttribute("data-i18n"), "Hermes is calling.");
  s.schicke({ status: "completed" });
  assert.equal(s.kopf(), "Der Anruf ist beendet.");
  const leer = karte("de");
  leer.schicke({ status: "dialing", recipient_name: "   " });
  assert.equal(leer.kopf(), "Hermes ruft an.");
});

test("widget-anruf-name-gegenstelle K3: der Name steht als Text und unverändert im Kopf", () => {
  const s = karte("de");
  s.schicke({ status: "dialing", recipient_name: "<b>Mia</b> $& $1" });
  assert.equal(s.kopf(), "Hermes ruft <b>Mia</b> $& $1 an.");
});

test("widget-anruf-name-gegenstelle K3: auf Französisch nennt der Kopf den Namen beim Wählen, im Gespräch und am Ende; nahm niemand ab oder wurde abgebrochen, fehlt er", () => {
  const s = karte("fr");
  s.schicke({ status: "dialing", recipient_name: "Salon Mia" });
  assert.equal(s.kopf(), "Hermes appelle Salon Mia.");
  s.schicke({ status: "in_progress" });
  assert.equal(s.kopf(), "Hermes parle avec Salon Mia.");
  s.schicke({ status: "completed" });
  assert.equal(s.kopf(), "L'appel à Salon Mia est terminé.");
  const nein = karte("de");
  nein.schicke({ status: "dialing", recipient_name: "Salon Mia" });
  nein.schicke({ status: "failed" });
  assert.equal(nein.kopf(), "Niemand hat abgenommen.");
  nein.schicke({ status: "cancelled" });
  assert.equal(nein.kopf(), "Du hast den Anruf");
});

test("widget-anruf-name-gegenstelle K3: kommt der Name erst nach dem Status, ändert sich der Kopf sofort, und der Name bleibt bei späteren Meldungen ohne Namen", () => {
  const s = karte("de");
  s.schicke({ status: "dialing" });
  assert.equal(s.kopf(), "Hermes ruft an.");
  s.schicke({ status: "dialing", recipient_name: " Salon Mia " });
  assert.equal(s.kopf(), "Hermes ruft Salon Mia an.");
  s.schicke({ status: "dialing", recipient_name: null });
  assert.equal(s.kopf(), "Hermes ruft Salon Mia an.");
});

const UEBERSCHRIFTEN = [
  { status: "queued", reached: undefined, mitName: "Hermes is waiting for a free line.", ohneName: "Hermes is waiting for a free line." },
  { status: "dialing", reached: undefined, mitName: "Hermes is calling Salon Mia.", ohneName: "Hermes is calling." },
  { status: "in_progress", reached: undefined, mitName: "Hermes is speaking with Salon Mia.", ohneName: "Hermes is on the call." },
  { status: "completed", reached: undefined, mitName: "The call to Salon Mia has ended.", ohneName: "The call has ended." },
  { status: "completed", reached: "person", mitName: "Hermes was with Salon Mia.", ohneName: "The call has ended." },
  { status: "completed", reached: "mailbox", mitName: "The call to Salon Mia has ended.", ohneName: "The call has ended." },
  { status: "completed", reached: "nobody", mitName: "The call to Salon Mia has ended.", ohneName: "The call has ended." },
  { status: "failed", reached: undefined, mitName: "Nobody picked up.", ohneName: "Nobody picked up." },
  { status: "failed", reached: "person", mitName: "Hermes was with Salon Mia.", ohneName: "The call has ended." },
  { status: "failed", reached: "mailbox", mitName: "The call to Salon Mia has ended.", ohneName: "The call has ended." },
  { status: "failed", reached: "nobody", mitName: "Nobody picked up.", ohneName: "Nobody picked up." },
  { status: "cancelled", reached: undefined, mitName: "The call was cancelled.", ohneName: "The call was cancelled." },
  { status: "cancelled", reached: "person", mitName: "The call was cancelled.", ohneName: "The call was cancelled." },
];

for (const { status, reached, mitName, ohneName } of UEBERSCHRIFTEN) {
  for (const [name, erwartet] of [["Salon Mia", mitName], [null, ohneName]]) {
    test(`Anrufkarte: beim Stand ${status}, erreicht ${reached ?? "noch unbekannt"}, Name ${name ?? "unbekannt"} heißt die Überschrift „${erwartet}“`, () => {
      const s = karte("en");
      s.schicke({ status, recipient_name: name });
      if (reached) s.schicke({ result_summary: "Done.", result_pending: false, reached });
      assert.equal(`${s.kopf()} ${s.hole("[data-hud-em]").textContent}`.trim(), erwartet);
    });
  }
}
