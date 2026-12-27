import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarteMitFluegel } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const SKRIPT = kartenSkript((await ausgelieferteWidgets()).call);
const BILDER = 6;
const BILDER_BIS_ZUM_ENDE = 30;
const BILDER_IM_LANGEN_GESPRAECH = 250;

function karteIm(status) {
  const karte = anrufkarteMitFluegel(SKRIPT);
  karte.melde(status);
  return { karte, vorher: karte.fluegel.bilder(BILDER) };
}

for (const [von, nach] of [
  ["dialing", "in_progress"],
  ["in_progress", "completed"],
  ["in_progress", "failed"],
]) {
  test(`Wechselt der Anruf von ${von} zu ${nach}, zeichnet der Flügel zum selben Zeitpunkt etwas anderes`, () => {
    const bleibt = karteIm(von);
    const wechselt = karteIm(von);
    assert.deepEqual(wechselt.vorher, bleibt.vorher, "vor dem Wechsel zeichnen beide Karten dasselbe");

    wechselt.karte.melde(nach);
    const ohneWechsel = bleibt.karte.fluegel.bilder(BILDER);
    const mitWechsel = wechselt.karte.fluegel.bilder(BILDER);
    assert.equal(mitWechsel.length, BILDER, "der Flügel zeichnet nach dem Wechsel weiter");
    assert.notDeepEqual(mitWechsel, ohneWechsel);
  });
}

function weitesterSchlag(bilder) {
  const punkte = bilder.map((bild) => [...bild.matchAll(/lineTo:\[([^,]+),([^\]]+)\]/g)].flatMap(([, x, y]) => [Number(x), Number(y)]));
  const wege = punkte.slice(1).map((punkt, i) => punkt.reduce((summe, wert, k) => summe + Math.abs(wert - punkte[i][k]), 0) / punkt.length);
  return Math.max(...wege);
}

test("Nach einem gescheiterten Anruf schlägt der Flügel nur schwach, der große Schlag gehört dem Erfolg", () => {
  const schlagNach = (ende) => {
    const { karte } = karteIm("in_progress");
    karte.melde(ende);
    return weitesterSchlag(karte.fluegel.bilder(BILDER_BIS_ZUM_ENDE));
  };
  const erfolg = schlagNach("completed");
  for (const ende of ["failed", "cancelled"]) {
    const gescheitert = schlagNach(ende);
    assert.ok(erfolg > gescheitert, `${ende} schlägt schwächer als completed: ${String(gescheitert)} gegen ${String(erfolg)}`);
  }
});

test("Der Flügel schlägt im laufenden Gespräch immer weiter, nicht nur einmal", () => {
  const frueher = anrufkarteMitFluegel(SKRIPT);
  const spaeter = anrufkarteMitFluegel(SKRIPT);
  frueher.melde("in_progress");
  frueher.fluegel.bilder(BILDER);
  spaeter.fluegel.bilder(BILDER);
  spaeter.melde("in_progress");
  for (const karte of [frueher, spaeter]) karte.fluegel.bilder(BILDER_IM_LANGEN_GESPRAECH);

  const [a, b] = [frueher, spaeter].map((karte) => karte.fluegel.bilder(BILDER));
  assert.equal(a.length, BILDER, "der Flügel zeichnet weiter");
  assert.notDeepEqual(a, b, "beide Flügel schlagen versetzt; stünden sie still, zeichneten sie zur selben Zeit dasselbe");
});
