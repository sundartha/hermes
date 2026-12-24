import assert from "node:assert/strict";
import { test } from "node:test";

import { nummerZeigen } from "../../src/ui/widgets/my-number/karte.ts";

const NUMMER = "+492115550142";
const BREITE_JE_SCHRIFT_PX = 5;
const HOECHSTENS_MESSUNGEN = 1000;

function knoten(text = "") {
  const kinder = [];
  return {
    textContent: text,
    style: {},
    get firstChild() {
      return kinder[0] ?? null;
    },
    setAttribute() {},
    appendChild: (kind) => kinder.push(kind),
    removeChild: (kind) => kinder.splice(kinder.indexOf(kind), 1),
  };
}

function nummernkarte(anfangsplatz) {
  let platz = anfangsplatz;
  let messungen = 0;
  const hoerer = new Map();
  const quelle = knoten(NUMMER);
  const ziel = Object.defineProperties(knoten(), {
    clientWidth: { get: () => platz },
    scrollWidth: {
      get: () => {
        messungen += 1;
        if (messungen > HOECHSTENS_MESSUNGEN) throw new Error("Die Karte findet keine passende Schriftgröße und misst endlos weiter");
        return Number.parseFloat(ziel.style.fontSize) * BREITE_JE_SCHRIFT_PX;
      },
    },
  });
  const dokument = {
    querySelector: (auswahl) => ({ '[data-mcp="number"]': quelle, ".nummer": ziel })[auswahl] ?? null,
    createElement: () => knoten(),
    defaultView: { addEventListener: (art, fn) => hoerer.set(art, [...(hoerer.get(art) ?? []), fn]) },
  };
  class Beobachter {
    observe() {}
  }
  nummerZeigen(dokument, Beobachter);
  return {
    schrift: () => ziel.style.fontSize,
    drehenAuf: (neuerPlatz) => {
      platz = neuerPlatz;
      for (const fn of hoerer.get("resize") ?? []) fn();
    },
  };
}

for (const [platz, schrift, fall] of [
  [400, "58px", "reichlich Platz, größte Schrift"],
  [290, "58px", "passt genau in der größten Schrift"],
  [289, "57px", "ein Pixel zu wenig, eine Stufe kleiner"],
  [250, "50px", "so groß, wie es gerade passt"],
  [60, "12px", "passt genau in der kleinsten Schrift"],
  [10, "12px", "passt nie, bleibt aber lesbar"],
]) {
  test(`#8881 K1: bei ${String(platz)} px Platz steht die Nummer der Nummernkarte in ${schrift} (${fall})`, () => {
    assert.equal(nummernkarte(platz).schrift(), schrift);
  });
}

test("#8881 K2: wird das Gerät gedreht, passt die Nummernkarte die Schrift an den neuen Platz an, kleiner und wieder größer", () => {
  const karte = nummernkarte(290);
  assert.equal(karte.schrift(), "58px", "vor dem Drehen");
  karte.drehenAuf(200);
  assert.equal(karte.schrift(), "40px", "nach dem Drehen auf 200 px");
  karte.drehenAuf(290);
  assert.equal(karte.schrift(), "58px", "nach dem Zurückdrehen auf 290 px");
});
