import assert from "node:assert/strict";
import { test } from "node:test";
import { kurzesLetztesWortHalten, kurzesSatzendeVerbinden } from "../src/lib/satzende.js";

const sichtbar = (text) => text.replaceAll("\u00a0", "⍽").replaceAll("\u00ad", "·");
const mitTrennstellen = (text) => text.replaceAll("·", "\u00ad");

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

const SCHLUESSE_DER_UNTERSEITEN = [
  { absatz: "die Um·lei·tung vor·her aus.", gehalten: "die Um·lei·tung vor·her⍽aus.", weil: "„aus.“ steht nie allein in der letzten Zeile" },
  { absatz: "off be·fore then.", gehalten: "off be·fore⍽then.", weil: "„then.“ steht nie allein in der letzten Zeile" },
  { absatz: "dei·ner Da·ten“ un·ten.", gehalten: "dei·ner Da·ten“⍽unten.", weil: "ein kurzes letztes Wort bleibt ganz" },
  { absatz: "its date and time.", gehalten: "its date and⍽time.", weil: "zusammen 8 Zeichen passen in eine Zeile" },
  { absatz: "Be·stä·ti·gung kommt noch.", gehalten: "Be·stä·ti·gung kommt noch.", weil: "zusammen 10 Zeichen dürfen umbrechen, sonst reißt die Zeile davor auf" },
  { absatz: "der Ver·trag ge·kün·digt.", gehalten: "der Ver·trag ge·kün·digt.", weil: "ein langes letztes Wort bleibt trennbar" },
];

for (const { absatz, gehalten, weil } of SCHLUESSE_DER_UNTERSEITEN) {
  test(`Schluss eines Absatzes auf Kündigen, Widerruf, Hilfe und 404 „${absatz}“: ${weil}`, () => {
    assert.equal(sichtbar(kurzesLetztesWortHalten(mitTrennstellen(absatz))), gehalten);
  });
}
