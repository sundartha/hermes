import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarteMitFluegel } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const SKRIPT = kartenSkript((await ausgelieferteWidgets()).call);
const BILDER = 6;

function zeichneNach(karte, meldungen) {
  return meldungen.map((status) => {
    if (status) karte.melde(status);
    return karte.fluegel.bilder(BILDER);
  });
}

test("Kommt derselbe Status mehrfach, schlägt der Flügel der Anrufkarte ohne Neustart weiter", () => {
  const einmal = zeichneNach(anrufkarteMitFluegel(SKRIPT), ["in_progress", null, null]);
  const mehrfach = zeichneNach(anrufkarteMitFluegel(SKRIPT), ["in_progress", "in_progress", "in_progress"]);

  assert.equal(einmal.flat().length, BILDER * einmal.length, "der Flügel zeichnet durchgehend");
  assert.deepEqual(mehrfach, einmal);
});

test("Bei einem anderen Status beginnt der Flügelschlag neu, egal wie weit der vorige war", () => {
  const [, , nachLangemSchlag] = zeichneNach(anrufkarteMitFluegel(SKRIPT), ["in_progress", null, "dialing"]);
  const [, vorher, nachKurzemSchlag] = zeichneNach(anrufkarteMitFluegel(SKRIPT), ["dialing", "in_progress", "dialing"]);
  const [, , ohneWechsel] = zeichneNach(anrufkarteMitFluegel(SKRIPT), ["dialing", null, null]);

  assert.equal(vorher.length, BILDER);
  assert.deepEqual(nachLangemSchlag, nachKurzemSchlag, "der neue Schlag hängt nicht vom vorigen ab");
  assert.notDeepEqual(nachLangemSchlag, ohneWechsel, "der neue Schlag beginnt vorn");
});

test("Ein Status, der vor dem Flügelbild eintrifft, gilt nach dem Laden", () => {
  const nachDemLaden = (status) => {
    const karte = anrufkarteMitFluegel(SKRIPT, { bildGeladen: false });
    assert.doesNotThrow(() => karte.melde(status));
    assert.deepEqual(karte.fluegel.bilder(BILDER), [], "ohne Bild ist noch kein Flügel zu sehen");
    karte.fluegel.bild.laedt();
    const bilder = karte.fluegel.bilder(BILDER);
    assert.equal(bilder.length, BILDER, "nach dem Laden zeichnet der Flügel");
    return bilder;
  };
  const waehlt = nachDemLaden("dialing");
  const laeuft = nachDemLaden("in_progress");
  const beendet = nachDemLaden("completed");

  assert.notDeepEqual(laeuft, waehlt, "in_progress ist nach dem Laden zu sehen");
  assert.notDeepEqual(beendet, waehlt, "completed ist nach dem Laden zu sehen");
  assert.notDeepEqual(beendet, laeuft);
});
