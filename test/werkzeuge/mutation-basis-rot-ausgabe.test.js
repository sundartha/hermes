import assert from "node:assert/strict";
import { test } from "node:test";

import { IM_TESTLAUF, mitProbe, mutation, TESTLAUF, TESTLAUF_IMPORTIERT_TESTDATEI, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const SECHZIG_ZEILEN_UND_ROT = `for (let zeile = 1; zeile <= 60; zeile += 1) console.log(\`Zeile \${zeile}\`);
console.error("Fehler am Ende");
process.exitCode = 1;
`;
const FUENFTAUSEND_ZEICHEN_UND_ROT = `console.log("x".repeat(5000));
console.log("Ende");
process.exitCode = 1;
`;
const NUR_BEIM_ZWEITEN_FEHLER_ROT = `import { fehlerzeile } from ${JSON.stringify(IM_TESTLAUF)};
console.log("gruene Ausgabe");
process.exitCode = fehlerzeile() === "export const zwei = 2 - 2;" ? 1 : 0;
`;
const ZWEI_ZEILEN = "export const eins = 1 + 1;\nexport const zwei = 2 + 2;\n";
const VORHER = {
  "src/quelle.mjs": "export {};\n",
  "test/gruen.test.js": NUR_BEIM_ZWEITEN_FEHLER_ROT,
  "test/lang.test.js": FUENFTAUSEND_ZEICHEN_UND_ROT,
  "test/laut.test.js": SECHZIG_ZEILEN_UND_ROT,
  [TESTLAUF]: TESTLAUF_IMPORTIERT_TESTDATEI,
};

function ausgabeUnter(stdout, datei) {
  const kopf = `Basis rot: ${datei} war bei src/quelle.mjs:1/0 zweimal ohne Mutant rot und ist für den Rest des Jobs ausgeschlossen\n`;
  assert.ok(stdout.includes(kopf), `Erwartet: ${kopf}Bekommen: ${stdout}`);
  const [ausgabe] = stdout.slice(stdout.indexOf(kopf) + kopf.length).split(/\n(?=Basis rot: |src\/quelle\.mjs:|\n?### Mutation )/);
  return ausgabe;
}

test("Der Mutationslauf zeigt, warum eine Testdatei schon ohne eingebauten Fehler rot ist", ZEITGRENZE, async (t) => {
  const { ergebnisse, stdout } = await mitProbe({ vorher: VORHER, nachher: { "src/quelle.mjs": ZWEI_ZEILEN } }, (probe) => mutation(probe));

  await t.test("von 61 Zeilen Ausgabe stehen die letzten 40 eingerückt unter ihrem Namen", () => {
    const zeilen = ausgabeUnter(stdout, "test/laut.test.js").split("\n");
    assert.deepEqual([zeilen.length, zeilen[0], zeilen[38], zeilen[39]], [40, "  Zeile 22", "  Zeile 60", "  Fehler am Ende"]);
  });

  await t.test("von mehr als 5000 Zeichen Ausgabe stehen die letzten 4000", () => {
    const ausgabe = ausgabeUnter(stdout, "test/lang.test.js");
    assert.equal(ausgabe.length, 4000);
    assert.equal(ausgabe.slice(-8), "x\n  Ende");
  });

  await t.test("eine Testdatei, die nur mit einem Fehler rot ist, findet ihn, und ihre Ausgabe erscheint nicht", () => {
    const { ergebnis, test: gefundenVon } = ergebnisse[1];
    assert.deepEqual([ergebnis, gefundenVon], ["getötet", "test/gruen.test.js"]);
    assert.doesNotMatch(stdout, /Basis rot: test\/gruen|gruene Ausgabe/);
  });
});
