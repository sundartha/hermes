import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { ESLint } from "eslint";

const WURZEL = resolve(import.meta.dirname, "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/kein-wackel-muster";
const NEUE_DATEI = "test/anrufe/neu-ohne-liste.test.js";
const KOPF = 'import { test, beforeEach, afterEach } from "node:test";\n';

async function wackel(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

const GETEILT = [
  ["in einem Test beschrieben, im nächsten gelesen", "let zaehler = 0;\ntest('a', () => {\n  zaehler = 5;\n});\ntest('b', () => {\n  console.log(zaehler);\n});\n", 2],
  ["var statt let", "var liste = [];\ntest('a', () => {\n  liste = [1];\n});\ntest('b', () => {\n  console.log(liste);\n});\n", 2],
  ["hochgezählt und im anderen Test gelesen", "let n = 0;\ntest('a', () => {\n  n++;\n});\nit('b', () => {\n  console.log(n);\n});\n", 2],
  ["test.only als zweiter Test", "let n = 0;\ntest('a', async () => {\n  n += 1;\n});\ntest.only('b', function () {\n  console.log(n);\n});\n", 2],
];

for (const [name, quelltext, zeile] of GETEILT) {
  test(`geteilter Zustand in neuer Testdatei: ${name} meldet Datei, Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(NEUE_DATEI, KOPF + quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, zeile);
    assert.match(gefunden[0].message, /geteilter Zustand/);
    assert.match(gefunden[0].message, /je Test eigenen Zustand anlegen oder im afterEach zurücksetzen/);
  });
}

const OHNE_TEILEN = [
  ["nur in einem Test beschrieben und gelesen", "let n = 0;\ntest('a', () => {\n  n = 1;\n  console.log(n);\n});\ntest('b', () => {});\n"],
  ["in beforeEach neu gesetzt", "let n = 0;\nbeforeEach(() => {\n  n = 0;\n});\ntest('a', () => {\n  n = 1;\n});\ntest('b', () => {\n  console.log(n);\n});\n"],
  ["im afterEach zurückgesetzt", "let n = 0;\nafterEach(() => {\n  n = 0;\n});\ntest('a', () => {\n  n = 1;\n});\ntest('b', () => {\n  console.log(n);\n});\n"],
  ["nur außerhalb der Tests gesetzt", "let n = 0;\nn = 2;\ntest('a', () => {\n  console.log(n);\n});\ntest('b', () => {\n  console.log(n);\n});\n"],
  ["const wird nie beschrieben", "const n = [];\ntest('a', () => {\n  n.push(1);\n});\ntest('b', () => {\n  console.log(n);\n});\n"],
  ["Test-eigene let in jedem Test", "test('a', () => {\n  let n = 0;\n  n = 1;\n  console.log(n);\n});\ntest('b', () => {\n  let n = 0;\n  console.log(n);\n});\n"],
  ["jeder lesende Test setzt den Wert selbst zurück", "let n = [];\ntest('a', () => {\n  n = [];\n  n.push(1);\n});\ntest('b', () => {\n  n = [];\n  console.log(n);\n});\n"],
  ["jeder lesende Test zählt selbst hoch", "let n = 0;\ntest('a', () => {\n  n += 1;\n  console.log(n);\n});\ntest('b', () => {\n  n += 1;\n  console.log(n);\n});\n"],
  ["in einem Test beschrieben, nur im Hook gelesen", "let n = 0;\nafterEach(() => {\n  console.log(n);\n});\ntest('a', () => {\n  n = 1;\n});\n"],
];

for (const [name, quelltext] of OHNE_TEILEN) {
  test(`kein geteilter Zustand in neuer Testdatei: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(NEUE_DATEI, KOPF + quelltext), []);
  });
}
