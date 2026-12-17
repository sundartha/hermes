import assert from "node:assert/strict";
import { test } from "node:test";

import { nummerZeigen } from "../../src/ui/widgets/my-number/karte.ts";

const QUELLE = '[data-mcp="number"]';
const ZIEL = ".nummer";
const NUMMER = "+492115550142";
const NUMMER_IN_GRUPPEN = ["+49", "211", "555", "01", "42"];

function knoten(text = "") {
  const element = {
    textContent: text,
    style: {},
    kinder: [],
    aenderungen: 0,
    get firstChild() {
      return element.kinder[0] ?? null;
    },
    setAttribute: () => {
      element.aenderungen += 1;
    },
    appendChild: (kind) => {
      element.aenderungen += 1;
      element.kinder.push(kind);
    },
    removeChild: (kind) => {
      element.aenderungen += 1;
      element.kinder = element.kinder.filter((vorhanden) => vorhanden !== kind);
    },
  };
  return element;
}

function dokumentOhne(fehlend) {
  const ziel = knoten();
  ziel.kinder.push(knoten("Platzhalter"));
  const knotenJeAuswahl = new Map([
    [QUELLE, knoten(NUMMER)],
    [ZIEL, ziel],
  ]);
  knotenJeAuswahl.delete(fehlend);
  return {
    querySelector: (auswahl) => knotenJeAuswahl.get(auswahl) ?? null,
    createElement: () => knoten(),
  };
}

function zaehlenderBeobachter() {
  const zaehler = { angelegt: 0, ziele: [] };
  class Beobachter {
    constructor() {
      zaehler.angelegt += 1;
    }

    observe(ziel) {
      zaehler.ziele.push(ziel);
    }
  }
  return { Beobachter, zaehler };
}

for (const fehlend of [QUELLE, ZIEL]) {
  test(`nummerZeigen ohne ${fehlend} bricht ab, bevor ein Beobachter angelegt wird`, () => {
    const dokument = dokumentOhne(fehlend);
    const { Beobachter, zaehler } = zaehlenderBeobachter();

    assert.throws(() => nummerZeigen(dokument, Beobachter));

    assert.equal(zaehler.angelegt, 0, `ohne ${fehlend} wird kein Beobachter angelegt`);
    assert.equal(zaehler.ziele.length, 0, `ohne ${fehlend} wird nichts beobachtet`);
    const aenderungenAmZiel = dokument.querySelector(ZIEL)?.aenderungen ?? 0;
    assert.equal(aenderungenAmZiel, 0, `ohne ${fehlend} bleibt ${ZIEL} unverändert`);
  });
}

test(`mit vollständigem Dokument beobachtet nummerZeigen die Quelle und füllt ${ZIEL}`, () => {
  const dokument = dokumentOhne(null);
  const { Beobachter, zaehler } = zaehlenderBeobachter();

  nummerZeigen(dokument, Beobachter);

  assert.equal(zaehler.angelegt, 1, "mit beiden Elementen wird ein Beobachter angelegt");
  assert.equal(zaehler.ziele.length, 1, "mit beiden Elementen wird ein Ziel beobachtet");
  assert.equal(zaehler.ziele[0], dokument.querySelector(QUELLE), `beobachtet wird ${QUELLE}`);
  const gezeigt = dokument.querySelector(ZIEL).kinder.map((huelle) => huelle.kinder[0]?.textContent);
  assert.deepEqual(gezeigt, NUMMER_IN_GRUPPEN, `${ZIEL} zeigt die Nummer in Gruppen`);
});
