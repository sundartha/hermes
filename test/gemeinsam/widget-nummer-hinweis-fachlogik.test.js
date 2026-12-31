import assert from "node:assert/strict";
import { test } from "node:test";

import { hinweisZeigen } from "../../src/ui/widgets/my-number/karte.ts";

const NUMMER = '[data-mcp="number"]';
const STAND = '[data-mcp="numberStatusText"]';
const HINWEIS = ".hinweis";
const TELEFONNUMMER = "+492115550142";
const STAND_TEXT = "Your number is being set up.";

function knoten(text = "") {
  const klassen = new Set();
  return {
    textContent: text,
    firstChild: null,
    style: { animationDelay: "" },
    klassen,
    classList: {
      toggle(name, an) {
        if (an) klassen.add(name);
        else klassen.delete(name);
        return an;
      },
    },
    setAttribute() {},
    appendChild() {},
    removeChild() {},
  };
}

function dokument(nummerText, standText) {
  const jeAuswahl = new Map([
    [NUMMER, knoten(nummerText)],
    [STAND, knoten(standText)],
    [HINWEIS, knoten()],
  ]);
  const hinweis = jeAuswahl.get(HINWEIS);
  return {
    querySelector: (auswahl) => jeAuswahl.get(auswahl) ?? null,
    createElement: () => knoten(),
    knoten: (auswahl) => jeAuswahl.get(auswahl),
    hinweis,
  };
}

function meldenderBeobachter() {
  const beobachtend = [];
  class Beobachter {
    constructor(rueckruf) {
      this.rueckruf = rueckruf;
    }

    observe() {
      beobachtend.push(this.rueckruf);
    }
  }
  return { Beobachter, melde: () => beobachtend.forEach((rueckruf) => rueckruf()) };
}

function sichtbar(hinweis) {
  return [...hinweis.klassen].sort();
}

const FAELLE = [
  { nummer: TELEFONNUMMER, stand: "", klassen: ["satz"], warum: "eine Nummer ohne Stand zeigt den Satz" },
  { nummer: TELEFONNUMMER, stand: STAND_TEXT, klassen: ["satz"], warum: "eine Nummer verdrängt den Stand" },
  { nummer: "—", stand: STAND_TEXT, klassen: ["stand"], warum: "ohne Nummer (—) zeigt das Feld den Stand" },
  { nummer: "", stand: "Deine Nummer wird eingerichtet.", klassen: ["stand"], warum: "ohne Nummer (leer) zeigt das Feld den Stand" },
  { nummer: "  —  ", stand: STAND_TEXT, klassen: ["stand"], warum: "— mit Leerraum gilt als keine Nummer" },
  { nummer: "—", stand: "", klassen: [], warum: "ohne Nummer und ohne Stand bleibt das Feld verborgen" },
  { nummer: "—", stand: "   ", klassen: [], warum: "ein Stand aus Leerzeichen gilt als kein Stand" },
  { nummer: "", stand: "", klassen: [], warum: "leere Karte zeigt kein Glasfeld" },
];

for (const fall of FAELLE) {
  test(`Nummernkarte mit Nummer ${JSON.stringify(fall.nummer)} und Stand ${JSON.stringify(fall.stand)}: ${fall.warum}`, () => {
    const seite = dokument(fall.nummer, fall.stand);
    const { Beobachter } = meldenderBeobachter();

    hinweisZeigen(seite, Beobachter);

    assert.deepEqual(sichtbar(seite.hinweis), fall.klassen, `${HINWEIS} trägt genau ${JSON.stringify(fall.klassen)}`);
  });
}

test("Kommt die Nummer erst nach dem Laden, wechselt das Glasfeld vom Verborgenen zum Satz und zurück zum Stand", () => {
  const seite = dokument("—", "");
  const { Beobachter, melde } = meldenderBeobachter();
  hinweisZeigen(seite, Beobachter);
  assert.deepEqual(sichtbar(seite.hinweis), [], "vor dem Werkzeugergebnis ist das Feld verborgen");

  seite.knoten(NUMMER).textContent = TELEFONNUMMER;
  melde();
  assert.deepEqual(sichtbar(seite.hinweis), ["satz"], "mit Nummer zeigt das Feld den Satz");

  seite.knoten(NUMMER).textContent = "—";
  seite.knoten(STAND).textContent = STAND_TEXT;
  melde();
  assert.deepEqual(sichtbar(seite.hinweis), ["stand"], "ohne Nummer mit Stand zeigt das Feld den Stand");
});
