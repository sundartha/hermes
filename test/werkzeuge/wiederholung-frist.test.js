import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PRUEFEN = fileURLToPath(new URL("../../tools/pruefen.mjs", import.meta.url));

function git(ordner, ...args) {
  return execFileSync("git", args, { cwd: ordner, encoding: "utf8" }).trim();
}

function fristFuer(anzahlTests, weitere = []) {
  const ordner = mkdtempSync(join(tmpdir(), "frist-"));
  try {
    writeFileSync(join(ordner, "basis.txt"), "x\n");
    git(ordner, "init", "-q", "-b", "master");
    git(ordner, "config", "user.email", "t@example.invalid");
    git(ordner, "config", "user.name", "t");
    git(ordner, "add", ".");
    git(ordner, "commit", "-qm", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    const pfade = [...Array.from({ length: anzahlTests }, (_, i) => `test/b/t${i}.test.js`), ...weitere];
    for (const pfad of pfade) {
      mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
      writeFileSync(join(ordner, pfad), "neu\n");
    }
    git(ordner, "add", ".");
    git(ordner, "commit", "-q", "--allow-empty", "-m", "pr");
    const { status, stdout } = spawnSync(process.execPath, [PRUEFEN, "wiederholung-frist", "--basis", basis], { cwd: ordner, encoding: "utf8" });
    return { status, stdout: stdout.trim() };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const tabelle = [
  [0, 15],
  [1, 15],
  [15, 15],
  [16, 16],
  [31, 26],
  [58, 44],
  [60, 45],
  [61, 45],
  [200, 45],
];

for (const [dateien, minuten] of tabelle) {
  test(`Wiederholungsfrist bei ${dateien} betroffenen Testdateien: ${minuten} Minuten`, () => {
    assert.deepEqual(fristFuer(dateien), { status: 0, stdout: String(minuten) });
  });
}

test("Wiederholungsfrist zählt nur Testdateien, nicht andere geänderte Dateien", () => {
  assert.deepEqual(fristFuer(16, ["src/a.js", "test/b/hilfe.js", "tools/x.mjs"]), { status: 0, stdout: "16" });
});
