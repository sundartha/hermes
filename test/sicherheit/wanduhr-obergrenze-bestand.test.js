import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { ESLint } from "eslint";

const WURZEL = resolve(import.meta.dirname, "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/keine-wanduhr-obergrenze";
const NEUE_DATEI = "test/ausfallproben/neu-ohne-liste.test.js";
const GEFUNDEN =
  "Feste Wanduhr-Obergrenze: Die Messung schwankt unter Runner-Last und macht den Test zufällig rot. Richtig: die Uhr einspeisen (Vorbild test/ausfallproben/ausfallprobe-instanz-tod-laststabil.test.js) und den genauen Wert prüfen, oder den Abstand zur Last messen statt einer festen Obergrenze.";
const BESTAND = [
  ["test/ausfallproben/ausfallprobe-deploy-bei-anruf-meldet-gruen-oder-rot.test.js", 1],
  ["test/ausfallproben/ausfallprobe-elevenlabs-langsam-meldet-gruen-oder-rot.test.js", 2],
  ["test/ausfallproben/ausfallprobe-instanz-tod-meldet-gruen-oder-rot.test.js", 1],
  ["test/ausfallproben/ausfallprobe-meldet-gruen-oder-rot-und-bleibt-lokal.test.js", 1],
  ["test/ausfallproben/ausfallprobe-postgres-neustart-meldet-gruen-oder-rot.test.js", 1],
];

function mitGrenzen(anzahl) {
  const grenzen = Array.from({ length: anzahl }, (_, nummer) => `export const a${nummer} = lauf.gemessen <= 2000;\n`);
  return `const lauf = {};\n${grenzen.join("")}`;
}

async function wanduhr(datei, anzahl) {
  const [ergebnis] = await eslint.lintText(mitGrenzen(anzahl), { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL).map(({ line, message }) => ({ line, message }));
}

function wenigerMeldung(datei, zahl) {
  if (zahl === 1) return `Datei aus Liste streichen: ${datei} hat keine feste Wanduhr-Obergrenze mehr.`;
  return `Zahl senken: ${datei} hat nur noch 1 feste Wanduhr-Obergrenzen, geführt sind 2 (eslint.config.js, WANDUHR_OBERGRENZE_AUSNAHMEN).`;
}

for (const [datei, zahl] of BESTAND) {
  test(`${datei}: eine Grenze mehr als geführt meldet genau den überzähligen Fund`, async () => {
    assert.deepEqual(await wanduhr(datei, zahl + 1), [{ line: zahl + 2, message: GEFUNDEN }]);
  });

  test(`${datei}: eine Grenze weniger als geführt meldet "${wenigerMeldung(datei, zahl)}"`, async () => {
    assert.deepEqual(await wanduhr(datei, zahl - 1), [{ line: 1, message: wenigerMeldung(datei, zahl) }]);
  });

  test(`${datei}: genau die geführte Zahl bleibt grün`, async () => {
    assert.deepEqual(await wanduhr(datei, zahl), []);
  });
}

test("eine Datei außerhalb des Bestands meldet jede feste Grenze", async () => {
  assert.deepEqual(await wanduhr(NEUE_DATEI, 2), [
    { line: 2, message: GEFUNDEN },
    { line: 3, message: GEFUNDEN },
  ]);
});
