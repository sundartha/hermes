import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarteMitFluegel } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const SKRIPT = kartenSkript((await ausgelieferteWidgets()).call);
const BILDER = 6;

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
