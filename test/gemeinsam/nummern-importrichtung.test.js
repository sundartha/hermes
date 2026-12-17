import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const karte = JSON.parse(readFileSync(new URL("../../tools/bausteine.json", import.meta.url), "utf8"));
const baustein = (name) => karte.bausteine.find((eintrag) => eintrag.baustein === name);

test("nummern-importrichtung: anrufe importiert nichts mehr aus nummern, der Bestand führt das Paar nicht mehr", () => {
  const paar = karte.altlast.find((eintrag) => eintrag.von === "anrufe" && eintrag.nach === "nummern");
  assert.equal(paar, undefined);
});

for (const datei of ["src/telephony/adapters/telnyx/numbers.js"]) {
  test(`nummern-importrichtung: ${datei} gehört zu telefonie, nicht mehr zu nummern und ist kein Eingang`, () => {
    assert.ok(baustein("telefonie"), "Bereich telefonie muss in der Karte stehen");
    assert.equal(baustein("nummern").quellen.includes(datei), false);
    assert.equal(baustein("nummern").eingaenge.includes(datei), false);
    assert.equal(baustein("anrufe").eingaenge.includes(datei), false);
    assert.equal(baustein("telefonie").eingaenge.includes(datei), false);
  });
}
