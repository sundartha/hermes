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

function dokument(nummerText, standText, fehlend = null) {
  const jeAuswahl = new Map([
    [NUMMER, knoten(nummerText)],
    [STAND, knoten(standText)],
    [HINWEIS, knoten()],
  ]);
  const hinweis = jeAuswahl.get(HINWEIS);
  if (fehlend) jeAuswahl.delete(fehlend);
  return {
    querySelector: (auswahl) => jeAuswahl.get(auswahl) ?? null,
    createElement: () => knoten(),
    knoten: (auswahl) => jeAuswahl.get(auswahl),
    hinweis,
  };
}

function merkenderBeobachter() {
  const angelegt = [];
  class Beobachter {
    constructor(rueckruf) {
      this.eintrag = { rueckruf, ziele: [] };
      angelegt.push(this.eintrag);
    }

    observe(ziel) {
      this.eintrag.ziele.push(ziel);
    }
  }
  return { Beobachter, angelegt };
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
    const { Beobachter } = merkenderBeobachter();

    hinweisZeigen(seite, Beobachter);

    assert.deepEqual(sichtbar(seite.hinweis), fall.klassen, `${HINWEIS} trägt genau ${JSON.stringify(fall.klassen)}`);
  });
}

for (const fehlend of [NUMMER, STAND, HINWEIS]) {
  test(`hinweisZeigen ohne ${fehlend} bricht ab, bevor ein Beobachter angelegt wird`, () => {
    const seite = dokument(TELEFONNUMMER, STAND_TEXT, fehlend);
    const { Beobachter, angelegt } = merkenderBeobachter();

    assert.throws(() => hinweisZeigen(seite, Beobachter), new RegExp(fehlend.replace(/[[\]."]/g, "\\$&")));

    assert.equal(angelegt.length, 0, `ohne ${fehlend} wird kein Beobachter angelegt`);
    assert.deepEqual(sichtbar(seite.hinweis), [], `ohne ${fehlend} ändert sich keine Klasse`);
  });
}

test("mit vollständigem Dokument wirft hinweisZeigen nicht", () => {
  const seite = dokument(TELEFONNUMMER, STAND_TEXT);
  const { Beobachter } = merkenderBeobachter();

  assert.doesNotThrow(() => hinweisZeigen(seite, Beobachter));
});

test("kommt die Nummer erst nach dem Laden, wechselt das Glasfeld vom Verborgenen zum Satz und zurück zum Stand", () => {
  const seite = dokument("—", "");
  const { Beobachter, angelegt } = merkenderBeobachter();

  hinweisZeigen(seite, Beobachter);
  assert.deepEqual(sichtbar(seite.hinweis), [], "vor dem Werkzeugergebnis ist das Feld verborgen");

  const beobachtet = angelegt.flatMap((eintrag) => eintrag.ziele);
  assert.equal(beobachtet.length, 2, "Nummer und Stand werden beobachtet");
  assert.ok(beobachtet.includes(seite.knoten(NUMMER)), `beobachtet wird ${NUMMER}`);
  assert.ok(beobachtet.includes(seite.knoten(STAND)), `beobachtet wird ${STAND}`);

  const rueckrufFuer = (ziel) => angelegt.find((eintrag) => eintrag.ziele.includes(ziel)).rueckruf;

  seite.knoten(NUMMER).textContent = TELEFONNUMMER;
  rueckrufFuer(seite.knoten(NUMMER))();
  assert.deepEqual(sichtbar(seite.hinweis), ["satz"], "mit Nummer zeigt das Feld den Satz");

  seite.knoten(NUMMER).textContent = "—";
  seite.knoten(STAND).textContent = STAND_TEXT;
  rueckrufFuer(seite.knoten(STAND))();
  assert.deepEqual(sichtbar(seite.hinweis), ["stand"], "ohne Nummer mit Stand zeigt das Feld den Stand");
});
