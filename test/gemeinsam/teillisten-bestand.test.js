import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { ratschenBefunde } from "./json-speicher-nutzung.js";
import { ROOT } from "../helpers.js";

const ORDNER = path.join(ROOT, "test/gemeinsam/json-bestand");
const NUTZER = ["test/anrufe/a.test.js", "test/anrufe/b.test.js", "test/helpers.js"];
const NEU = "test/anrufe/neu.test.js";
const MELDUNG_NEU = `anrufe: ${NEU} nutzt den JSON-Speicher und steht nicht in der Bestandsliste; gegen Postgres schreiben (starteHermesAufPglite in test/pg-helpers.js)`;
const MELDUNG_ERLEDIGT =
  "anrufe: test/anrufe/a.test.js steht in der Liste, nutzt den JSON-Speicher dort aber nicht; Zeile streichen und Obergrenze senken";

const liste = (name) => {
  const [kopf, ...zeilen] = readFileSync(path.join(ORDNER, `${name}.txt`), "utf8").split("\n").filter(Boolean);
  return { grenze: Number(kopf.replace("obergrenze ", "")), zeilen };
};
const dateiname = (zeile) => path.posix.basename(zeile);
const befunde = (nutzer, listen) => ratschenBefunde(nutzer, new Map(Object.entries({
  wurzel: "obergrenze 1\ntest/helpers.js\n",
  ...listen,
})));

const TEILUNGEN = [
  ["gemeinsam", "gemeinsam.2", "p"],
  ["anrufe", "anrufe.2", "ie6"],
];

for (const [erste, zweite, grenzname] of TEILUNGEN) {
  test(`Teillisten: ${erste} und ${zweite} teilen die Dateien an ${grenzname} ohne Doppel`, () => {
    const vorn = liste(erste);
    const hinten = liste(zweite);
    assert.ok(vorn.zeilen.every((zeile) => dateiname(zeile) < grenzname), erste);
    assert.ok(hinten.zeilen.every((zeile) => dateiname(zeile) >= grenzname), zweite);
    assert.equal(new Set([...vorn.zeilen, ...hinten.zeilen]).size, vorn.zeilen.length + hinten.zeilen.length);
    assert.equal(vorn.grenze, vorn.zeilen.length);
    assert.equal(hinten.grenze, hinten.zeilen.length);
  });
}

const NEUE_TEILUNGEN = [
  ["anrufe", "anrufe.3", "e"],
  ["anrufe.3", "anrufe.2", "ie6"],
  ["anrufe.2", "anrufe.4", "t"],
  ["gemeinsam", "gemeinsam.3", "g"],
  ["gemeinsam.3", "gemeinsam.2", "p"],
];

for (const [erste, zweite, grenzname] of NEUE_TEILUNGEN) {
  test(`Teillisten: ${erste} liegt ganz vor ${grenzname}, ${zweite} ab ${grenzname}, ohne Doppel`, () => {
    for (const name of [erste, zweite]) {
      assert.doesNotThrow(() => liste(name), `Teilliste ${name}.txt muss in ${ORDNER} stehen`);
    }
    const vorn = liste(erste);
    const hinten = liste(zweite);
    const zuWeitHinten = vorn.zeilen.filter((zeile) => dateiname(zeile) >= grenzname);
    const zuWeitVorn = hinten.zeilen.filter((zeile) => dateiname(zeile) < grenzname);
    assert.deepEqual(zuWeitHinten, [], `${erste} darf nur Dateinamen vor ${grenzname} enthalten`);
    assert.deepEqual(zuWeitVorn, [], `${zweite} darf nur Dateinamen ab ${grenzname} enthalten`);
    assert.equal(new Set([...vorn.zeilen, ...hinten.zeilen]).size, vorn.zeilen.length + hinten.zeilen.length);
    assert.equal(vorn.grenze, vorn.zeilen.length, `Obergrenze von ${erste} ist ihre Zeilenzahl`);
    assert.equal(hinten.grenze, hinten.zeilen.length, `Obergrenze von ${zweite} ist ihre Zeilenzahl`);
  });
}

test("Teillisten: ein Bereich darf auf Teillisten mit eigener Obergrenze verteilt sein", () => {
  const geteilt = { anrufe: "obergrenze 1\ntest/anrufe/a.test.js\n", "anrufe.2": "obergrenze 1\ntest/anrufe/b.test.js\n" };
  assert.deepEqual(befunde(NUTZER, geteilt), []);
  assert.deepEqual(befunde(NUTZER.slice(1), geteilt), [MELDUNG_ERLEDIGT]);
  assert.deepEqual(befunde([...NUTZER, NEU], geteilt), [MELDUNG_NEU]);
});

test("Teillisten: falsche Obergrenze, Doppel und fremder Bereich machen rot", () => {
  const geteilt = { anrufe: "obergrenze 1\ntest/anrufe/a.test.js\n", "anrufe.2": "obergrenze 1\ntest/anrufe/b.test.js\n" };
  const zuHoch = { ...geteilt, "anrufe.2": "obergrenze 2\ntest/anrufe/b.test.js\n" };
  assert.deepEqual(befunde(NUTZER, zuHoch), [
    "anrufe.2: 1 Zeilen, Obergrenze 2; beide muessen gleich sein und sinken nur",
  ]);
  const beide = { ...geteilt, "anrufe.2": "obergrenze 2\ntest/anrufe/a.test.js\ntest/anrufe/b.test.js\n" };
  assert.deepEqual(befunde(NUTZER, beide), ["anrufe: test/anrufe/a.test.js steht in mehr als einer Teilliste"]);
  const ohneKopf = { ...geteilt, "anrufe.2": "test/anrufe/b.test.js\n" };
  assert.deepEqual(befunde(NUTZER, ohneKopf), ["anrufe.2: erste Zeile muss obergrenze ZAHL sein"]);
  const doppelt = { ...geteilt, "anrufe.2": "obergrenze 2\ntest/anrufe/b.test.js\ntest/anrufe/b.test.js\n" };
  assert.deepEqual(befunde(NUTZER, doppelt), ["anrufe.2: test/anrufe/b.test.js steht doppelt in der Liste"]);
  assert.deepEqual(befunde(NUTZER, { ...geteilt, "neubereich.2": "obergrenze 0\n" }), [
    "neubereich: fuer diesen Bereich gibt es keine Bestandsliste",
  ]);
});
