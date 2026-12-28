import assert from "node:assert/strict";
import { test } from "node:test";

import { IM_TESTLAUF, mitProbe, mutation, TESTLAUF, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const LAUT_UND_ROT = `for (let zeile = 1; zeile <= 60; zeile += 1) console.log(\`Zeile \${zeile}\`);
console.error("Fehler am Ende");
process.exitCode = 1;
`;
const LANG_UND_ROT = `console.log("x".repeat(5000));
console.log("Ende");
process.exitCode = 1;
`;
const NUR_MIT_FEHLER_ROT = `import { mitFehler } from ${JSON.stringify(IM_TESTLAUF)};
console.log("gruene Ausgabe");
process.exitCode = mitFehler() ? 1 : 0;
`;

function lauf(testlauf) {
  const vorher = { "src/quelle.mjs": "export {};\n", "test/probe.test.js": "", [TESTLAUF]: testlauf };
  return mitProbe({ vorher, nachher: { "src/quelle.mjs": "export const wert = true;\n" } }, (probe) => mutation(probe));
}

function basisRot({ stdout }) {
  const [zeile, ...ausgabe] = stdout.slice(stdout.indexOf("Basis rot: "), stdout.indexOf("\n### Mutation ")).split("\n");
  return { zeile, ausgabe: ausgabe.join("\n") };
}

test("Ist eine Testdatei zweimal ohne Mutant rot, nennt die Basis-rot-Ausgabe nach der bisherigen Zeile die letzten 40 Zeilen ihrer Ausgabe eingerückt", ZEITGRENZE, async () => {
  const { zeile, ausgabe } = basisRot(await lauf(LAUT_UND_ROT));
  assert.equal(zeile, "Basis rot: test/probe.test.js war bei src/quelle.mjs:1/0 zweimal ohne Mutant rot und ist für den Rest des Jobs ausgeschlossen");
  const zeilen = ausgabe.split("\n");
  assert.equal(zeilen.length, 40);
  assert.equal(zeilen[0], "  Zeile 22");
  assert.equal(zeilen[38], "  Zeile 60");
  assert.equal(zeilen[39], "  Fehler am Ende");
});

test("Die Ausgabe eines roten Kontrolllaufs ist auf 4000 Zeichen gekürzt und behält das Ende", ZEITGRENZE, async () => {
  const { ausgabe } = basisRot(await lauf(LANG_UND_ROT));
  assert.equal(ausgabe.length, 4000);
  assert.equal(ausgabe.endsWith("\n  Ende"), true);
});

test("Ist die Testdatei ohne Mutant grün, steht keine Ausgabe der Testdatei im Ergebnis", ZEITGRENZE, async () => {
  const { ergebnisse, stdout } = await lauf(NUR_MIT_FEHLER_ROT);
  assert.equal(ergebnisse[0].ergebnis, "getötet");
  assert.doesNotMatch(stdout, /Basis rot|gruene Ausgabe/);
});
