import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { saubereUmgebung } from "../helpers/abdeckung-im-plan.mjs";
import { STRYKER_KOPF } from "../helpers/stryker-kopf.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const FRIST = Date.parse("2100-01-01");
const PROBETEST = "test/probe.test.js";

const PREIS = `${STRYKER_KOPF}
export const waehrung = "EUR";
export function preis() {
  return stryMutAct_9fa48("1") ? 0 : 42;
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
const PRUEFT_ANFANG_DES_BUENDELS = `${IMPORTE}
assert.match(buendeln(process.cwd()), /^var Probe = /);
`;
const IMPORTIERT_DIREKT = `import assert from "node:assert/strict";
import { preis } from "../src/preis.mjs";
assert.equal(preis(), 42);
`;
const BAUT_IN_ANDEREM_ORDNER = `import { cpSync, mkdirSync } from "node:fs";
${IMPORTE}
mkdirSync("../anderer-ordner", { recursive: true });
cpSync("src", "../anderer-ordner/src", { recursive: true });
assert.equal(ausfuehren(buendeln(process.cwd() + "/../anderer-ordner")).preis(), 42);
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
  const ordner = realpathSync(mkdtempSync(join(tmpdir(), "mutation-buendel-")));
  try {
    const repo = join(ordner, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "test"));
    symlinkSync(join(WURZEL, "node_modules"), join(repo, "node_modules"), "dir");
    writeFileSync(join(repo, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(repo, "src/preis.mjs"), PREIS);
    writeFileSync(join(repo, "test/buendel.mjs"), BUENDEL);
    writeFileSync(join(repo, "test/testbaenke-run.mjs"), 'await import("../" + process.argv[3]);\n');
    writeFileSync(join(repo, PROBETEST), probetest);
    const plan = { frist: FRIST, tests: [PROBETEST], dateien: ["src/preis.mjs"], abdeckung: {}, protokoll: join(ordner, "protokoll.jsonl"), basisRot: join(ordner, "basis-rot.json") };
    writeFileSync(join(ordner, "plan.json"), JSON.stringify(plan));
    const NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --stack-trace-limit=7`.trim();
    await skriptLauf("pruefen.mjs mutant", [process.execPath, PRUEFEN, "mutant"], { cwd: repo, env: saubereUmgebung({ NODE_OPTIONS, TEIL: "0", TEILE: "1", __STRYKER_ACTIVE_MUTANT__: "1", MUTATION_PLAN: join(ordner, "plan.json") }) });
    const { ergebnis, test: toeter = null, ausgeschlossen = [] } = JSON.parse(readFileSync(plan.protokoll, "utf8"));
    return { ergebnis, toeter, ausgeschlossen };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const GETOETET = { ergebnis: "getötet", toeter: PROBETEST, ausgeschlossen: [] };
const UEBERLEBT = { ergebnis: "überlebt", toeter: null, ausgeschlossen: [] };
const AUSGESCHLOSSEN = { ergebnis: "nicht zu Ende geprüft, 0 von 1 Tests, 1 ausgeschlossen, weil schon ohne Fehler rot", toeter: null, ausgeschlossen: [PROBETEST] };

for (const [verhalten, probetest, erwartet] of [
  ["Ein Test, der das mutierte Ergebnis in einem gebündelten Widget ohne process prüft, tötet den Mutanten", PRUEFT_PREIS, GETOETET],
  ["Ein Test, der das Widget in einem Kindprozess mit anderem Arbeitsordner bündelt, tötet den Mutanten", BAUT_IM_KINDPROZESS, GETOETET],
  ["Ein Test, der die mutierte Quelldatei direkt importiert, tötet den Mutanten", IMPORTIERT_DIREKT, GETOETET],
  ["Prüft ein Test im gebündelten Widget nur etwas, das der Mutant nicht ändert, überlebt der Mutant", PRUEFT_WAEHRUNG, UEBERLEBT],
  ["Ein Test, der nur an der zusätzlichen Zeile zum Einschalten des Mutanten scheitert, zählt nicht als Töter und wird ausgeschlossen", PRUEFT_ANFANG_DES_BUENDELS, AUSGESCHLOSSEN],
  ["Baut ein Test ein eigenes Widget in einem anderen Ordner, bleibt der Mutant dort aus und überlebt", BAUT_IN_ANDEREM_ORDNER, UEBERLEBT],
  ["Der Mutationslauf reicht die NODE_OPTIONS seines Aufrufers an die Tests weiter", BRAUCHT_NODE_OPTIONS_DES_AUFRUFERS, UEBERLEBT],
]) {
  test(verhalten, async () => {
    assert.deepEqual(await mutationslauf(probetest), erwartet);
  });
}
