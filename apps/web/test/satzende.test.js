import assert from "node:assert/strict";
import { test } from "node:test";
import { endetMitLangemWort, kurzesSatzendeVerbinden } from "../src/lib/satzende.js";

const SCHLUESSE = [
  { absatz: "Hermes ist nur für dich da.", verbunden: "Hermes ist nur für dich\u00a0da.", trennbar: false, weil: "zwei kurze letzte Wörter bleiben zusammen" },
  { absatz: "dass das Gespräch zusammengefasst wird.", verbunden: "dass das Gespräch zusammengefasst wird.", trennbar: false, weil: "ein langes vorletztes Wort bleibt für sich" },
  { absatz: "ein Wortprotokoll und eine Zusammenfassung.", verbunden: "ein Wortprotokoll und eine Zusammenfassung.", trennbar: true, weil: "ein langes letztes Wort darf getrennt werden" },
  { absatz: "Amtsgericht Neuss, HRB 25796", verbunden: "Amtsgericht Neuss, HRB 25796", trennbar: false, weil: "eine Angabe ohne Punkt bleibt, wie sie ist" },
];

for (const { absatz, verbunden, trennbar, weil } of SCHLUESSE) {
  test(`Schluss eines Rechtstexts „${absatz}“: ${weil}`, () => {
    assert.deepEqual({ verbunden: kurzesSatzendeVerbinden(absatz), trennbar: endetMitLangemWort(absatz) }, { verbunden, trennbar });
  });
}
