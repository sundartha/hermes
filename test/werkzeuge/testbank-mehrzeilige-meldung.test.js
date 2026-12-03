import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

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

test("Eine einzeilige Fehlermeldung erscheint unverändert ohne Zusatzzeilen", () => {
  const ausgabe = ausgabeFuer("einzeilig", "nur eine Zeile");
  assert.match(ausgabe, /✗ einzeilig[^\n]*\n {2}nur eine Zeile\n(?! {4})/);
});

test("Eine mehrzeilige Meldung wird auf 20 Zeilen begrenzt", () => {
  const zeilen = Array.from({ length: 30 }, (_, i) => `z${i + 1}`).join("\n");
  const ausgabe = ausgabeFuer("lang", zeilen);
  assert.match(ausgabe, /^ {4}z20$/m);
  assert.doesNotMatch(ausgabe, /^ {4}z21$/m);
});

test("Jede Zusatzzeile der Meldung ist auf 200 Zeichen gekürzt", () => {
  const ausgabe = ausgabeFuer("breit", `kopf\n${"x".repeat(300)}`);
  assert.match(ausgabe, new RegExp(`^ {4}x{200}$`, "m"));
});
