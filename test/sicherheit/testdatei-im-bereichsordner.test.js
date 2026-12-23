import assert from "node:assert/strict";
import test from "node:test";

import { Linter } from "eslint";

import testRegeln from "../../tools/eslint-rules/tests.js";

function befunde(datei) {
  const konfiguration = [
    {
      files: ["**/*.js", "**/*.mjs", "**/*.ts"],
      plugins: { x: { rules: { bereich: testRegeln.rules["testdatei-im-bereich"] } } },
      rules: { "x/bereich": "error" },
      languageOptions: { sourceType: "module", ecmaVersion: "latest" },
    },
  ];
  return new Linter().verify("export const a = 1;\n", konfiguration, datei).filter((meldung) => meldung.ruleId === "x/bereich");
}

const FAELLE = [
  ["test/neu.test.js", 1],
  ["test/neu.test.mjs", 1],
  ["test/neu.test.ts", 1],
  ["test/anrufe/neu.test.js", 0],
  ["test/sicherheit/neu.test.js", 0],
  ["test/helpers.js", 0],
  ["test/gemeinsam/hilfe.mjs", 0],
];

for (const [datei, erwartet] of FAELLE) {
  test(`Testdatei im Bereichsordner: ${datei} hat ${erwartet} Befunde`, () => {
    assert.equal(befunde(datei).length, erwartet);
  });
}

test("Testdatei im Bereichsordner: die Meldung nennt die Bereiche aus tools/bereiche.json", () => {
  const [befund] = befunde("test/neu.test.js");
  assert.match(befund.message, /test\/<bereich>\/<name>\.test\.js/);
  assert.match(befund.message, /rueckfrage, posteingang, abrechnung/);
  assert.match(befund.message, /website-onboarding/);
});

const ORDNER_FAELLE = [
  ["test/erfunden/neu.test.js", 1],
  ["test/mandant/neu.test.js", 0],
  ["test/helpers/hilfe.mjs", 0],
  ["test/fixtures/hilfe.mjs", 0],
  ["test/anrufe/unter/neu.test.js", 0],
  ["test/erfunden/unter/neu.test.js", 1],
];

for (const [datei, erwartet] of ORDNER_FAELLE) {
  test(`Testordner: ${datei} hat ${erwartet} Befunde`, () => {
    assert.equal(befunde(datei).length, erwartet);
  });
}

const BEREICHE = ["rueckfrage", "posteingang", "abrechnung", "nummern", "anmeldung", "website-onboarding", "anrufe", "werkzeuge", "gemeinsam"];
const QUERSCHNITT = ["anrufpause", "ausfallproben", "betrieb", "einstellungen", "fixtures", "helpers", "last", "mandant", "sicherheit", "start", "utils"];

for (const datei of ["test/erfunden/neu.test.js", "test/neu.test.js"]) {
  test(`Testordner: die Meldung für ${datei} nennt Bereiche und Querschnittsordner`, () => {
    const [befund] = befunde(datei);
    for (const name of [...BEREICHE, ...QUERSCHNITT]) assert.match(befund.message, new RegExp(`\\b${name}\\b`));
  });
}

const KARTEN_ORDNER_FAELLE = [
  ["test/anrufe/x.test.js", 0],
  ["test/selbstbedienung/x.test.js", 1],
  ["test/kundenkonto/x.test.js", 0],
  ["test/anmeldung/x.test.js", 0],
  ["test/website-onboarding/x.test.js", 0],
  ["test/gemeinsam/x.test.js", 0],
  ["test/werkzeuge/x.test.js", 0],
  ["test/erfunden/x.test.js", 1],
];

for (const [datei, erwartet] of KARTEN_ORDNER_FAELLE) {
  test(`Testordner aus der Bausteinkarte: ${datei} hat ${erwartet} Befunde`, () => {
    assert.equal(befunde(datei).length, erwartet, `${datei}: gültige Testordner kommen aus tools/bausteine.json`);
  });
}

test("Testordner aus der Bausteinkarte: die Meldung für test/erfunden/x.test.js nennt tools/bausteine.json", () => {
  const [befund] = befunde("test/erfunden/x.test.js");
  assert.match(befund.message, /tools\/bausteine\.json/, "die Meldung nennt die einzige Karte tools/bausteine.json");
});
