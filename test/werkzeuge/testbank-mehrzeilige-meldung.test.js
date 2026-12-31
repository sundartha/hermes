import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { failuresIn } from "../testbaenke-run.mjs";

const BANK = resolve(import.meta.dirname, "../testbaenke-run.mjs");

function ausgabeFuer(testName, meldung) {
  const ordner = mkdtempSync(join(tmpdir(), "bank-meldung-"));
  try {
    const datei = join(ordner, "meldung.test.js");
    writeFileSync(
      datei,
      `import { test } from "node:test";\ntest(${JSON.stringify(testName)}, () => { throw new Error(${JSON.stringify(meldung)}); });\n`,
    );
    const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
    const lauf = spawnSync(process.execPath, [BANK, "regression", "meldung.test.js"], {
      cwd: ordner,
      encoding: "utf8",
      env: { ...umgebung, NODE_ENV: "test" },
    });
    return `${lauf.stdout}${lauf.stderr}`;
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Eine mehrzeilige Fehlermeldung erscheint mit allen drei Zeilen in der Ausgabe", () => {
  const ausgabe = ausgabeFuer("mehrzeilig", "erste Zeile\nzweite Zeile\n\ndritte Zeile");
  assert.match(ausgabe, /✗ mehrzeilig/);
  assert.match(ausgabe, /^ {2}erste Zeile$/m);
  assert.match(ausgabe, /^ {4}zweite Zeile$/m);
  assert.match(ausgabe, /^ {4}dritte Zeile$/m);
});

const tapMitFehler = (fehler) => ["TAP version 13", "# Subtest: probe", "not ok 1 - probe", "  ---", "  failureType: 'testCodeFailure'", ...fehler, "  code: 'ERR_TEST_FAILURE'", "  ..."].join("\n");
const mehrzeilig = (...zeilen) => ["  error: |-", ...zeilen.map((zeile) => `    ${zeile}`)];
const zeilenVonBis = (von, bis) => Array.from({ length: bis - von + 1 }, (_, index) => `z${von + index}`);

for (const [fall, fehler, erwartet] of [
  ["eine einzeilige Meldung hat keine Zusatzzeilen", ["  error: 'nur eine Zeile'"], []],
  ["von 30 Zeilen erscheinen die ersten 20, also 19 Zusatzzeilen", mehrzeilig(...zeilenVonBis(1, 30)), zeilenVonBis(2, 20)],
  ["eine Zusatzzeile mit 300 Zeichen ist auf 200 gekürzt", mehrzeilig("kopf", "x".repeat(300)), ["x".repeat(200)]],
]) {
  test(`Fehlermeldung im Testbericht: ${fall}`, () => {
    const [{ moreLines }] = failuresIn(tapMitFehler(fehler));
    assert.deepEqual(moreLines.map((zeile) => zeile.trim()), erwartet);
  });
}
