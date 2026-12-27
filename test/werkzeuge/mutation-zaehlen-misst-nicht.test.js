import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { gelaufen, mitProbe, mutation, quelldateien, werkzeugLauf, zaehlen, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const VORHER = { "src/a.js": "export {};\n", "src/a/x.js": "export {};\n", "test/eins.test.js": "", "test/zwei.test.js": "" };
const NACHHER = { "src/a.js": "export const a = true;\n", "src/a/x.js": "export const x = true;\nexport const y = true;\n" };

function zeileAn(text, offset) {
  const davor = text.slice(0, offset);
  return davor.split("\n").length;
}

test("mutation --zaehlen mit MUTATION_ABDECKUNG zählt nur: keine Testdatei läuft, src/ bleibt unverändert, keine Datei <teil>.json entsteht", ZEITGRENZE, async () => {
  await mitProbe({ vorher: VORHER, nachher: NACHHER }, async (probe) => {
    const vorDemZaehlen = quelldateien(probe);
    const { status, ausgabe } = await werkzeugLauf(probe, ["mutation", "--zaehlen"], { umgebung: { MUTATION_ABDECKUNG: probe.ablage, GITHUB_OUTPUT: join(probe.arbeit, "github-output.txt") } });
    assert.equal(status, 0, ausgabe);
    assert.match(ausgabe, /^3 Mutanten, 2 Teile$/m);
    assert.deepEqual(gelaufen(probe), []);
    assert.deepEqual(quelldateien(probe), vorDemZaehlen);
    assert.deepEqual(readdirSync(probe.ablage), []);
  });
});

test("Zählen und Lauf geben demselben Fehler dieselbe Nummer, auch wenn neben src/a.js ein Ordner src/a/ liegt", ZEITGRENZE, async () => {
  await mitProbe({ vorher: VORHER, nachher: NACHHER }, async (probe) => {
    const { stellen } = await zaehlen(probe);
    const { ergebnisse } = await mutation(probe);
    const gezaehlt = Object.entries(stellen).map(([nummer, { datei, offset }]) => [nummer, `${datei}:${zeileAn(NACHHER[datei], offset)}`]);
    assert.equal(gezaehlt.length, 3);
    assert.deepEqual(ergebnisse.map(({ nummer, stelle }) => [nummer, stelle]).sort(), gezaehlt.sort());
  });
});
