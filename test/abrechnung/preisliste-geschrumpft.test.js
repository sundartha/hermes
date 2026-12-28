import assert from "node:assert/strict";
import { test } from "node:test";

import { preislisteGeschrumpft } from "../../src/billing/eingang.ts";

const FAELLE = [
  { lage: "10 Zeilen, neu 4: abgelehnt", zeilenBisher: 10, zeilenNeu: 4, geschrumpft: true },
  { lage: "10 Zeilen, neu 5: übernommen", zeilenBisher: 10, zeilenNeu: 5, geschrumpft: false },
  { lage: "11 Zeilen, neu 5: abgelehnt", zeilenBisher: 11, zeilenNeu: 5, geschrumpft: true },
  { lage: "11 Zeilen, neu 6: übernommen", zeilenBisher: 11, zeilenNeu: 6, geschrumpft: false },
  { lage: "10 Zeilen, neu 30: übernommen", zeilenBisher: 10, zeilenNeu: 30, geschrumpft: false },
  { lage: "nie geladen, neu 1: übernommen", zeilenBisher: null, zeilenNeu: 1, geschrumpft: false },
];

for (const { lage, zeilenBisher, zeilenNeu, geschrumpft } of FAELLE) {
  test(`Eine Preisliste mit weniger als der Hälfte der bisherigen Zeilen lehnt Hermes ab. Bisher ${lage}`, () => {
    assert.equal(preislisteGeschrumpft({ zeilenBisher, zeilenNeu }), geschrumpft);
  });
}
