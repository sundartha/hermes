import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { extraArgsFrom, parseNodeSummary } from "../i18n-catalog-run.mjs";
import { patternFlagsFor } from "../testbaenke-run.mjs";

const TESTORDNER = resolve(import.meta.dirname, "..");
const BAENKE = ["regression", "gates", "abnahme"];
const TESTAUFRUF = /\b(?:test|it)\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;

function mitTestdatei(namen, pruefe) {
  const ordner = mkdtempSync(join(tmpdir(), "testbaenke-"));
  const datei = join(ordner, "probe.test.js");
  const protokoll = join(ordner, "gelaufen");
  const umgebung = { ...process.env };
  delete umgebung.NODE_TEST_CONTEXT;
  writeFileSync(
    datei,
    `import { appendFileSync } from "node:fs";
import { test } from "node:test";
for (const name of ${JSON.stringify(namen)}) test(name, () => appendFileSync(${JSON.stringify(protokoll)}, JSON.stringify(name) + "\\n"));
`,
  );
  const gelaufen = (schalter) => {
    rmSync(protokoll, { force: true });
    const lauf = spawnSync(process.execPath, ["--test", "--test-reporter=dot", ...schalter, datei], { encoding: "utf8", env: umgebung });
    assert.equal(lauf.status, 0, `der Probelauf ist rot: ${lauf.stdout}${lauf.stderr}`);
    if (!existsSync(protokoll)) return [];
    return readFileSync(protokoll, "utf8").trimEnd().split("\n").map((zeile) => JSON.parse(zeile));
  };
  try {
    return pruefe(gelaufen);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

function testnamen() {
  const namen = globSync("**/*.test.{js,ts}", { cwd: TESTORDNER }).flatMap((datei) =>
    [...readFileSync(join(TESTORDNER, datei), "utf8").matchAll(TESTAUFRUF)].map(([, , roh]) => roh.split("${")[0].replace(/\\(.)/g, "$1")),
  );
  return [...new Set(namen)].filter((name) => name !== "");
}

test("Testbänke: gewöhnlicher Test, Katalogfall und Abnahmekriterium laufen je in genau ihrer Bank, keiner geht verloren", () => {
  const gewoehnlich = "gewöhnlicher Test";
  const katalogfall = "GAP-99 Katalogfall";
  const kriterium = "ABNAHME-A8-PROBE: Kriterium";
  const alle = [gewoehnlich, katalogfall, kriterium];
  mitTestdatei(alle, (gelaufen) => {
    assert.deepEqual(gelaufen([]), alle, "ohne Schalter laufen alle drei");
    assert.deepEqual(Object.fromEntries(BAENKE.map((bank) => [bank, gelaufen(patternFlagsFor(bank))])), {
      regression: [gewoehnlich],
      gates: [katalogfall],
      abnahme: [kriterium],
    });
  });
});

test("Testbänke: jeder Testname unter test/ läuft in genau einer Bank", () => {
  const namen = testnamen();
  assert.notEqual(namen.length, 0, "unter test/ wurde kein Testname gefunden");
  mitTestdatei(namen, (gelaufen) => {
    const laeufe = new Map(namen.map((name) => [name, []]));
    for (const bank of BAENKE) for (const name of gelaufen(patternFlagsFor(bank))) laeufe.get(name).push(bank);
    const falsch = [...laeufe].filter(([, baenke]) => baenke.length !== 1).map(([name, baenke]) => `${name}: ${baenke.join(", ") || "keine Bank"}`);
    assert.deepEqual(falsch, [], "diese Tests laufen nie oder doppelt");
  });
});

const SUMMEN = ["# tests 42", "# pass 40", "# fail 2"];

test("Testlauf-Ergebnis: die Summenzeilen ergeben die Zahlen des Laufs", () => {
  assert.deepEqual(parseNodeSummary(SUMMEN.join("\n")), { tests: 42, pass: 40, fail: 2 });
});

for (const fehlend of SUMMEN) {
  test(`Testlauf-Ergebnis: ein abgebrochener Lauf ohne die Zeile „${fehlend}“ hat kein Ergebnis`, () => {
    assert.equal(parseNodeSummary(SUMMEN.filter((zeile) => zeile !== fehlend).join("\n")), null);
  });
}

test("Testlauf-Schalter: ohne -- gibt es keine zusätzlichen Schalter", () => {
  assert.deepEqual(extraArgsFrom(["node", "test/testbaenke-run.mjs", "regression", "test/a.test.js"]), []);
});

test("Testlauf-Schalter: alles nach -- geht unverändert an node --test", () => {
  const schalter = ["--experimental-test-coverage", "--test-coverage-lines=81"];
  assert.deepEqual(extraArgsFrom(["node", "test/testbaenke-run.mjs", "regression", "--", ...schalter]), schalter);
});
