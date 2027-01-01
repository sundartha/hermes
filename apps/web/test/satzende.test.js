import assert from "node:assert/strict";
import { test } from "node:test";
import { kurzesSatzendeVerbinden } from "../src/lib/satzende.js";

const sichtbar = (text) => text.replaceAll("\u00a0", "⍽");

const SCHLUESSE = [
  { absatz: "Hermes ist nur für dich da.", verbunden: "Hermes ist nur für dich⍽da.", weil: "zwei kurze letzte Wörter bleiben zusammen" },
  { absatz: "An informal email is enough.", verbunden: "An informal email is enough.", weil: "zusammen 10 Zeichen dürfen umbrechen, sonst reißt die Zeile davor auf" },
  { absatz: "It only changes if you agree.", verbunden: "It only changes if you agree.", weil: "zusammen 10 Zeichen dürfen umbrechen, sonst reißt die Zeile davor auf" },
  { absatz: "dass das Gespräch zusammengefasst wird.", verbunden: "dass das Gespräch zusammengefasst wird.", weil: "ein langes vorletztes Wort bleibt für sich" },
  { absatz: "ein Wortprotokoll und eine Zusammenfassung.", verbunden: "ein Wortprotokoll und eine Zusammenfassung.", weil: "ein langes letztes Wort bleibt für sich" },
  { absatz: "Amtsgericht Neuss, HRB 25796", verbunden: "Amtsgericht Neuss, HRB 25796", weil: "eine Angabe ohne Punkt bleibt, wie sie ist" },
];

for (const { absatz, verbunden, weil } of SCHLUESSE) {
  test(`Schluss eines Rechtstexts „${absatz}“: ${weil}`, () => {
    assert.equal(sichtbar(kurzesSatzendeVerbinden(absatz)), verbunden);
  });
}
