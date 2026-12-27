import assert from "node:assert/strict";
import { test } from "node:test";

import { mitProbe, mutation, TESTLAUF, TESTLAUF_IMPORTIERT_TESTDATEI, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const PROBETEST = "test/probe.test.js";

const preis = (ausdruck) => `export const waehrung = "EUR";
export function preis() {
  return ${ausdruck};
}
`;
const BUENDEL = `import { buildSync } from "esbuild";
import vm from "node:vm";
export function buendeln(arbeitsordner) {
  return buildSync({ absWorkingDir: arbeitsordner, entryPoints: ["src/preis.mjs"], bundle: true, write: false, format: "iife", globalName: "Probe" }).outputFiles[0].text;
}
export function ausfuehren(code) {
  return vm.runInNewContext(code + "; Probe", {});
}
`;

const IMPORTE = `import assert from "node:assert/strict";
import { ausfuehren, buendeln } from "./buendel.mjs";
`;
const PRUEFT_PREIS = `${IMPORTE}
assert.equal(ausfuehren(buendeln(process.cwd())).preis(), 42);
`;
const PRUEFT_WAEHRUNG = `${IMPORTE}
assert.equal(ausfuehren(buendeln(process.cwd())).waehrung, "EUR");
`;
const IMPORTIERT_DIREKT = `import assert from "node:assert/strict";
import { preis } from "../src/preis.mjs";
assert.equal(preis(), 42);
`;
const BAUT_IN_ANDEREM_ORDNER = `import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
${IMPORTE}
const ordner = mkdtempSync(tmpdir() + "/anderer-ordner-");
cpSync("src", ordner + "/src", { recursive: true });
assert.equal(ausfuehren(buendeln(ordner)).preis(), 42);
`;
const BAUT_IM_KINDPROZESS = `import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
writeFileSync("test/kind.mjs", 'import { ausfuehren, buendeln } from "./buendel.mjs"; console.log(ausfuehren(buendeln(process.argv[2])).preis());');
assert.equal(execFileSync(process.execPath, [process.cwd() + "/test/kind.mjs", process.cwd()], { cwd: "..", encoding: "utf8" }), "42\\n");
`;
const BRAUCHT_NODE_OPTIONS_DES_AUFRUFERS = `import assert from "node:assert/strict";
assert.equal(Error.stackTraceLimit, 7);
`;

async function mutationslauf(probetest) {
  const vorher = { "src/preis.mjs": preis("42"), "test/buendel.mjs": BUENDEL, [PROBETEST]: probetest, [TESTLAUF]: TESTLAUF_IMPORTIERT_TESTDATEI };
  return mitProbe({ vorher, nachher: { "src/preis.mjs": preis("40 + 2") } }, async (probe) => {
    const NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --stack-trace-limit=7`.trim();
    const { ergebnisse } = await mutation(probe, { umgebung: { NODE_OPTIONS } });
    return ergebnisse.map(({ ergebnis, test: toeter }) => ({ ergebnis, toeter }));
  });
}

const GETOETET = [{ ergebnis: "getötet", toeter: PROBETEST }];
const UEBERLEBT = [{ ergebnis: "überlebt", toeter: "" }];

for (const [verhalten, probetest, erwartet] of [
  ["Ein Test, der das mutierte Ergebnis in einem gebündelten Widget ohne process prüft, tötet den Mutanten", PRUEFT_PREIS, GETOETET],
  ["Ein Test, der das Widget in einem Kindprozess mit anderem Arbeitsordner bündelt, tötet den Mutanten", BAUT_IM_KINDPROZESS, GETOETET],
  ["Ein Test, der die mutierte Quelldatei direkt importiert, tötet den Mutanten", IMPORTIERT_DIREKT, GETOETET],
  ["Prüft ein Test im gebündelten Widget nur etwas, das der Mutant nicht ändert, überlebt der Mutant", PRUEFT_WAEHRUNG, UEBERLEBT],
  ["Kopiert ein Test die Quellen in einen anderen Ordner und baut dort, ist der Fehler mitkopiert, und der Test tötet den Mutanten", BAUT_IN_ANDEREM_ORDNER, GETOETET],
  ["Der Mutationslauf reicht die NODE_OPTIONS seines Aufrufers an die Tests weiter", BRAUCHT_NODE_OPTIONS_DES_AUFRUFERS, UEBERLEBT],
]) {
  test(verhalten, ZEITGRENZE, async () => {
    assert.deepEqual(await mutationslauf(probetest), erwartet);
  });
}
