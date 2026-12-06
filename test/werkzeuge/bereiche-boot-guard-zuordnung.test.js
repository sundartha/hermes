import assert from "node:assert/strict";
import { test } from "node:test";

import { echteKarte, fachlogikMuster, testZugangsMuster } from "../helpers/bausteinkarte.js";

const roh = echteKarte();
const TEST_ZUGAENGE = "testZugaenge";
const karte = roh.bausteine.map(({ baustein }) => ({ bereich: baustein }));

function muster(bereich, liste) {
  if (bereich !== TEST_ZUGAENGE) return liste === "eingaenge" ? [] : fachlogikMuster(roh, bereich);
  return liste === "eingaenge" ? testZugangsMuster(roh) : karte.flatMap((eintrag) => fachlogikMuster(roh, eintrag.bereich));
}

function treffer(bereich, liste, datei) {
  return muster(bereich, liste).some((eintrag) => eintrag.test(datei));
}

test("Bereichskarte: boot-guard ist Eingang im Bereich gemeinsam", () => {
  assert.equal(treffer(TEST_ZUGAENGE, "eingaenge", "src/boot-guard.ts"), true);
  assert.equal(treffer(TEST_ZUGAENGE, "fachlogik", "src/boot-guard.ts"), false);
});

test("Bereichskarte: boot-guard.ts waere ebenso Eingang", () => {
  assert.equal(treffer(TEST_ZUGAENGE, "eingaenge", "src/boot-guard.ts"), true);
});

test("Bereichskarte: boot-guard ist in keinem anderen Bereich erfasst", () => {
  const andere = karte.filter((e) => e.bereich !== TEST_ZUGAENGE && (treffer(e.bereich, "eingaenge", "src/boot-guard.ts") || treffer(e.bereich, "fachlogik", "src/boot-guard.ts")));
  assert.deepEqual(andere, []);
});

test("Bereichskarte: boot-guard-aehnliche Namen sind nicht erfasst", () => {
  assert.equal(treffer(TEST_ZUGAENGE, "eingaenge", "src/boot-guard-extra.js"), false);
});
