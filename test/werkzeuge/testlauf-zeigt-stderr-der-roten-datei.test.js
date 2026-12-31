import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const TESTLAUF = resolve(import.meta.dirname, "../testbaenke-run.mjs");

function laufen(quelltext) {
  const ordner = mkdtempSync(join(tmpdir(), "testlauf-stderr-"));
  try {
    const datei = join(ordner, "abbruch.test.js");
    writeFileSync(datei, quelltext);
    const ergebnis = spawnSync("node", [TESTLAUF, "regression", datei], {
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });
    return { ausgabe: ergebnis.stdout, status: ergebnis.status };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Eine beim Laden abbrechende Testdatei nach 30 langen Zeilen auf stderr", async (t) => {
  const { ausgabe, status } = laufen('for (let i = 1; i <= 30; i++) console.error("zeile-" + i + "-" + "x".repeat(300));\nthrow new Error("Datenbank antwortet nicht: ECONNRESET");\n');
  const block = ausgabe.split("\n").filter((zeile) => zeile.startsWith("    "));

  await t.test("bleibt rot und zeigt ihre Fehlermeldung", () => {
    assert.notEqual(status, 0);
    assert.match(ausgabe, /Datenbank antwortet nicht: ECONNRESET/);
  });

  await t.test("zeigt höchstens die letzten 20 Zeilen, nicht die ersten", () => {
    assert.equal(block.length, 20);
    assert.match(ausgabe, /zeile-30-/);
    assert.doesNotMatch(ausgabe, /zeile-10-/);
  });

  await t.test("kürzt jede Zeile auf 200 Zeichen hinter dem Einzug", () => {
    assert.equal(Math.max(...block.map((zeile) => zeile.length)), 204);
  });
});

test("Eine rote Datei mit eigener Testmeldung bekommt keinen stderr-Block", () => {
  const { ausgabe, status } = laufen(
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("rechnet", () => { console.error("nur-im-stderr"); assert.equal(1, 2); });\n',
  );
  assert.match(ausgabe, /✗ rechnet/);
  assert.doesNotMatch(ausgabe, /nur-im-stderr/);
  assert.notEqual(status, 0);
});
