import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = ".github/workflows/ci.yml";
const EINGABE_PRUEFEN = "src/utils/eingabe-pruefen.ts";

function betroffen(...dateien) {
  return JSON.parse(execFileSync("node", ["tools/pruefen.mjs", "betroffen", ...dateien], { cwd: WURZEL, encoding: "utf8" }));
}

test("betroffen nennt zu einer Workflow-Datei direkt die Tests, die ihren Pfad oder Namen als Text lesen", () => {
  const ergebnis = betroffen(WORKFLOW);
  assert.ok(Array.isArray(ergebnis.direkt) && Array.isArray(ergebnis.alle), JSON.stringify(ergebnis));
  for (const leser of ["test/last/lastlauf-abruf.test.js", "test/sicherheit/testschutz-workflow-taeglich.test.js", "test/werkzeuge/ci-aufruf-sammeljob.test.js"]) {
    assert.ok(ergebnis.direkt.includes(leser), `erwartet: direkt nennt ${leser}, der ${WORKFLOW} als Text liest\n${ergebnis.direkt.join("\n")}`);
  }
});

test("betroffen nennt zu einer Workflow-Datei in alle auch Tests, die eine lesende Hilfe importieren", () => {
  const { direkt, alle } = betroffen(WORKFLOW);
  const ueberHilfe = "test/werkzeuge/ci-issues-aufruf.test.js";
  assert.ok(alle.includes(ueberHilfe), `erwartet: alle nennt ${ueberHilfe}, das test/helpers/workflow-ausdruck.js importiert\n${alle.join("\n")}`);
  assert.ok(!direkt.includes(ueberHilfe), direkt.join("\n"));
  for (const pfad of direkt) assert.ok(alle.includes(pfad), `${pfad} steht in direkt, aber nicht in alle`);
  for (const pfad of [...direkt, ...alle]) assert.match(pfad, /\.test\./);
});

test("betroffen nennt zu einer TS-Datei weiter nur die Tests aus dem Importgraphen", () => {
  const { direkt, alle } = betroffen(EINGABE_PRUEFEN);
  assert.deepEqual(direkt, ["test/sicherheit/eingabe-pruefen.test.js"]);
  assert.ok(!alle.includes("test/gemeinsam/lint-meldung-absicht-und-weg.test.js"), alle.join("\n"));
});

test("betroffen gibt zu einer Nicht-JS-Datei, die kein Test liest, leere Listen und Exit-Code 0 aus", () => {
  const ungelesen = ["docs", ["nie", "gelesen", "durch", "einen", "test"].join("-") + ".yml"].join("/");
  const ausgabe = execFileSync("node", ["tools/pruefen.mjs", "betroffen", ungelesen], { cwd: WURZEL, encoding: "utf8" });
  assert.deepEqual(JSON.parse(ausgabe), { direkt: [], alle: [] });
});

test("betroffen vereinigt Graph und Textsuche bei gemischten Dateien, jede Testdatei einmal und sortiert", () => {
  const { alle } = betroffen(EINGABE_PRUEFEN, WORKFLOW);
  assert.ok(alle.includes("test/sicherheit/eingabe-pruefen.test.js"), alle.join("\n"));
  assert.ok(alle.includes("test/werkzeuge/ci-aufruf-sammeljob.test.js"), `erwartet: alle nennt test/werkzeuge/ci-aufruf-sammeljob.test.js, der ${WORKFLOW} liest\n${alle.join("\n")}`);
  assert.deepEqual(alle, [...new Set(alle)].sort());
});
