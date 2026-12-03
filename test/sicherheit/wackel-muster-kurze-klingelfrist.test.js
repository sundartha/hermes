import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/kein-wackel-muster";
const NEUE_DATEI = "test/anrufe/neu-ohne-liste.test.js";

async function wackel(quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, NEUE_DATEI) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

const HTTP = "await legeAnruf(srv, 1);\n";

const GEMELDET = [
  ["Zeichenkette 300", `const u = { VORSPANN_KLINGEL_FRIST_MS: "300" };\n${HTTP}`, 1],
  ["Zeichenkette 999 (Grenze)", `const u = { VORSPANN_KLINGEL_FRIST_MS: "999" };\n${HTTP}`, 1],
  ["Zahl 300", `const u = { VORSPANN_KLINGEL_FRIST_MS: 300 };\n${HTTP}`, 1],
  ["String(Konstante)", `const F = 300;\nconst u = { VORSPANN_KLINGEL_FRIST_MS: String(F) };\n${HTTP}`, 2],
  ["mit fetch", 'const u = { VORSPANN_KLINGEL_FRIST_MS: "300" };\nawait fetch("x");\n', 1],
  ["mit hebeAb", 'const u = { VORSPANN_KLINGEL_FRIST_MS: "300" };\nawait hebeAb(srv);\n', 1],
];

for (const [name, quelltext, zeile] of GEMELDET) {
  test(`kurze Klingelfrist neben HTTP-Aufruf: ${name} meldet Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, zeile);
    assert.match(gefunden[0].message, /kurze Klingelfrist neben HTTP-Aufruf/);
    assert.match(gefunden[0].message, /VORSPANN_KLINGEL_FRIST_MS auf mindestens 1000 setzen/);
  });
}

const GRUEN = [
  ["genau 1000", `const u = { VORSPANN_KLINGEL_FRIST_MS: "1000" };\n${HTTP}`],
  ["2000", `const u = { VORSPANN_KLINGEL_FRIST_MS: "2000" };\n${HTTP}`],
  ["kurze Frist ohne HTTP-Aufruf", 'const u = { VORSPANN_KLINGEL_FRIST_MS: "300" };\n'],
  ["Tabellenzeile", `const t = [["x", { VORSPANN_KLINGEL_FRIST_MS: "100" }]];\n${HTTP}`],
  ["anderer Schlüssel", `const u = { ANDERE_FRIST_MS: "300" };\n${HTTP}`],
  ["Wert aus Laufzeit", `const u = { VORSPANN_KLINGEL_FRIST_MS: lies() };\n${HTTP}`],
];

for (const [name, quelltext] of GRUEN) {
  test(`kurze Klingelfrist neben HTTP-Aufruf: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(quelltext), []);
  });
}
