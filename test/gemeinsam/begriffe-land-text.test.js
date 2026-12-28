import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assertKaufbaresLand,
  hatKaufbareVorwahl,
  kauflandFuer,
} from "../../src/begriffe/rufnummern.ts";
import { sanitizeProfile } from "../../src/begriffe/profil.ts";

const KAUFLAND_TABELLE = [
  ["us", "US"],
  ["US", "US"],
  ["DE", "US"],
  ["CA", "CA"],
  ["ca", "CA"],
  ["GB", "GB"],
  ["gb", "GB"],
  ["FR", "US"],
  [["CA"], "US"],
  [null, "US"],
  [undefined, "US"],
  ["", "US"],
  [["DE"], "US"],
];

test("kauflandFuer: Land als Text, alles andere ergibt das kaufbare Land", () => {
  for (const [land, erwartet] of KAUFLAND_TABELLE) {
    assert.equal(kauflandFuer(land), erwartet, JSON.stringify(land));
  }
});

test("assertKaufbaresLand: kaufbares Land geht durch, Text und fehlender Wert stehen in der Meldung", () => {
  assert.doesNotThrow(() => assertKaufbaresLand("us", "wo"));
  assert.doesNotThrow(() => assertKaufbaresLand("US", "wo"));
  assert.doesNotThrow(() => assertKaufbaresLand("CA", "wo"));
  assert.doesNotThrow(() => assertKaufbaresLand("ca", "wo"));
  assert.doesNotThrow(() => assertKaufbaresLand("GB", "wo"));
  assert.throws(() => assertKaufbaresLand("DE", "wo"), /^Error: wo: Land DE ist nicht kaufbar \(kaufbar: US, CA, GB\)$/);
  assert.throws(() => assertKaufbaresLand("", "wo"), /Land unbekannt ist nicht kaufbar/);
  assert.throws(() => assertKaufbaresLand(undefined, "wo"), /Land unbekannt ist nicht kaufbar/);
  assert.throws(() => assertKaufbaresLand(null, "wo"), /Land unbekannt ist nicht kaufbar/);
});

test("assertKaufbaresLand: ein Array oder eine Zahl ist kein Land, auch wenn sein Text eines waere", () => {
  assert.throws(() => assertKaufbaresLand(["US"], "wo"), /Land unbekannt ist nicht kaufbar/);
  assert.throws(() => assertKaufbaresLand(5, "wo"), /Land unbekannt ist nicht kaufbar/);
});

const VERKAUFTE_NUMMERN_TABELLE = [
  ["+443301234567", true],
  ["+12025550123", true],
  ["+33612345678", false],
  ["+4915799990001", false],
];

for (const [nummer, erwartet] of VERKAUFTE_NUMMERN_TABELLE) {
  test(`Die Nummer ${nummer} gilt ${erwartet ? "als" : "nicht als"} von Hermes verkaufte Nummer`, () => {
    assert.equal(hatKaufbareVorwahl(nummer), erwartet);
  });
}

test("sanitizeProfile: ohne Aenderung kommt ein leeres Profil, bekannte Felder bleiben", () => {
  assert.deepEqual(sanitizeProfile(null), {});
  assert.deepEqual(sanitizeProfile(undefined), {});
  assert.deepEqual(sanitizeProfile(0), {});
  assert.deepEqual(sanitizeProfile({ unrestricted: true, fremd: 1 }), { unrestricted: true });
});
