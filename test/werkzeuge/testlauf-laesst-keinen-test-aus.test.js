import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { extraArgsFrom, parseNodeSummary } from "../testbaenke-run.mjs";

const TESTLAUF = resolve(import.meta.dirname, "../testbaenke-run.mjs");

function testlauf(inhalt) {
  const ordner = mkdtempSync(join(tmpdir(), "testlauf-namen-"));
  try {
    writeFileSync(join(ordner, "probe.test.js"), `import { test } from "node:test";\n${inhalt}`);
    const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
    const lauf = spawnSync(process.execPath, [TESTLAUF, "regression", "probe.test.js"], {
      cwd: ordner,
      encoding: "utf8",
      env: { ...umgebung, NODE_ENV: "test" },
    });
    return { code: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Der Testlauf führt jeden Test aus, auch wenn sein Name mit einem Kürzel wie GAP-19 oder ABNAHME-A8 beginnt", () => {
  const { code, ausgabe } = testlauf(`
test("DID-14 Nummernkauf", () => {});
test("E2E-03 Sprachwechsel", () => {});
test("FMT-20 Rufnummer", () => {});
test("GAP-19 Absender", () => {});
test("LANG-19 Einstellung", () => {});
test("LAW-14 Löschen", () => {});
test("MCP-05 Fehlertext", () => {});
test("ORIG-01 Herkunft", () => {});
test("OUT-03 Länderliste", () => {});
test("PAY-01 Zahlung", () => {});
test("PROMPT-07 Briefing", () => {});
test("UI-09 Widget", () => {});
test("VOICE-12 Stimme", () => {});
test("WEB-13 Anmeldung", () => {});
test("WORLD-01 Länder", () => {});
test("Charakterisierung LANG-16 unbekannte Nummer", () => {});
test("ABNAHME-A8: Zusammenfassung", () => {});
`);
  assert.match(ausgabe, /^17 bestanden, 0 rot, \d+ s, 0 übersprungen$/m, `Alle 17 Tests der Datei sollen laufen, Ausgabe:\n${ausgabe}`);
  assert.equal(code, 0, `Ein Lauf mit 17 grünen Tests soll mit 0 enden, Ausgabe:\n${ausgabe}`);
});

for (const name of ["GAP-19 Absender", "ABNAHME-A8: Zusammenfassung"]) {
  test(`Schlägt der Test „${name}“ fehl, ist der Testlauf rot und nennt ihn`, () => {
    const { code, ausgabe } = testlauf(`test(${JSON.stringify(name)}, () => { throw new Error("kaputt"); });\n`);
    assert.equal(code, 1, `Der Lauf soll mit 1 enden, Ausgabe:\n${ausgabe}`);
    assert.ok(ausgabe.includes(`✗ ${name} (`), `Der Lauf soll „${name}“ als rot nennen, Ausgabe:\n${ausgabe}`);
  });
}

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
