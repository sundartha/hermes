import { test } from "node:test";
import assert from "node:assert/strict";

import { calleeIsOwner } from "../../src/anrufe/callee-is-owner.ts";

const FAELLE = [
  { lage: "genau die gespeicherte Nummer", to: "+491713920012", ownNumber: "+491713920012", erwartet: true },
  { lage: "eine Ziffer anders", to: "+491713920013", ownNumber: "+491713920012", erwartet: false },
  { lage: "gleiche Ziffern, anderes Land", to: "+441713920012", ownNumber: "+491713920012", erwartet: false },
  { lage: "ohne Pluszeichen", to: "491713920012", ownNumber: "+491713920012", erwartet: false },
  { lage: "nationale Schreibweise", to: "01713920012", ownNumber: "+491713920012", erwartet: false },
  { lage: "Vorwahl mit 00", to: "00491713920012", ownNumber: "+491713920012", erwartet: false },
  { lage: "Leerzeichen davor", to: " +491713920012", ownNumber: "+491713920012", erwartet: false },
  { lage: "Leerzeichen dahinter", to: "+491713920012 ", ownNumber: "+491713920012", erwartet: false },
  { lage: "unterdrückte Nummer", to: "anonymous", ownNumber: "+491713920012", erwartet: false },
  { lage: "leere Nummer", to: "", ownNumber: "+491713920012", erwartet: false },
  { lage: "Nummer null", to: null, ownNumber: "+491713920012", erwartet: false },
  { lage: "Nummer fehlt", to: undefined, ownNumber: "+491713920012", erwartet: false },
  { lage: "Nummer als Zahl", to: 491713920012, ownNumber: "+491713920012", erwartet: false },
  { lage: "gespeichert ist null", to: "+491713920012", ownNumber: null, erwartet: false },
  { lage: "gespeichert ist nichts", to: "+491713920012", ownNumber: undefined, erwartet: false },
  { lage: "gespeichert ist ein leerer Text", to: "+491713920012", ownNumber: "", erwartet: false },
  { lage: "gespeichert ist eine Zahl", to: "+491713920012", ownNumber: 491713920012, erwartet: false },
  { lage: "beide null", to: null, ownNumber: null, erwartet: false },
  { lage: "beide leer", to: "", ownNumber: "", erwartet: false },
];

for (const { lage, to, ownNumber, erwartet } of FAELLE) {
  test(`Am anderen Ende ${erwartet ? "ist der Kunde selbst" : "ist ein Fremder"}: ${lage}`, () => {
    assert.equal(calleeIsOwner({ to, ownNumber }), erwartet);
  });
}
