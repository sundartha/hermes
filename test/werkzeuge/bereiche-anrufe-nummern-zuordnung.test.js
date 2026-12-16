import assert from "node:assert/strict";
import { test } from "node:test";

import { karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte, fachlogikMuster } from "../helpers/bausteinkarte.js";

const roh = echteKarte();
const karte = karteAus(roh);

function treffer(baustein, liste, datei) {
  if (liste === "fachlogik") return fachlogikMuster(roh, baustein).some((muster) => muster.test(datei));
  return zuordnung(karte, datei).baustein?.baustein === baustein;
}

const NUMBERS = "src/telephony/adapters/telnyx/numbers.js";

test("Bereichskarte: telnyx numbers gehoert zu telefonie", () => {
  assert.equal(treffer("telefonie", "quellen", NUMBERS), true, "numbers.js muss zum Bereich telefonie gehören");
});

test("Bereichskarte: telnyx numbers nicht in nummern-quellen", () => {
  assert.equal(treffer("nummern", "quellen", NUMBERS), false);
});

test("Bereichskarte: telnyx numbers nicht in nummern-fachlogik", () => {
  assert.equal(treffer("nummern", "fachlogik", NUMBERS), false);
});

test("Bereichskarte: provisioning-geo bleibt in nummern", () => {
  assert.equal(treffer("nummern", "quellen", "src/telephony/provisioning-geo.ts"), true);
});
