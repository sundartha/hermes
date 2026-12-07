import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const PRUEFEN = fileURLToPath(new URL("../../tools/pruefen.mjs", import.meta.url));

function git(ordner, ...args) {
  return execFileSync("git", args, { cwd: ordner, encoding: "utf8" }).trim();
}

function schreibe(wurzel, pfad) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), "neu\n");
}

function fristMit(geaenderte) {
  const ordner = mkdtempSync(join(tmpdir(), "wiederholung-frist-"));
  try {
    schreibe(ordner, "README.md");
    git(ordner, "init", "-q", "-b", "master");
    git(ordner, "config", "user.email", "t@example.invalid");
    git(ordner, "config", "user.name", "t");
    git(ordner, "add", ".");
    git(ordner, "commit", "-qm", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    for (const pfad of geaenderte) schreibe(ordner, pfad);
    git(ordner, "add", ".");
    git(ordner, "commit", "-q", "--allow-empty", "-m", "pr");
    const { status, stdout } = spawnSync(process.execPath, [PRUEFEN, "wiederholung-frist", "--basis", basis], { cwd: ordner, encoding: "utf8" });
    return { status, minuten: stdout.trim() };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const testdateien = (anzahl) => Array.from({ length: anzahl }, (_, nr) => `test/b/t${nr}.test.js`);

const FRIST_BEI_25_DATEIEN = 47;

const TABELLE = [
  [0, "15"],
  [1, "15"],
  [6, "15"],
  [7, "17"],
  [8, "19"],
  [12, "25"],
  [20, "39"],
  [25, "47"],
  [31, "57"],
];

for (const [anzahl, erwartet] of TABELLE) {
  test(`Frist der Wiederholung bei ${anzahl} Testdateien: ${erwartet} Minuten`, () => {
    const { status, minuten } = fristMit(testdateien(anzahl));
    assert.equal(status, 0);
    assert.equal(minuten, erwartet, `Bei ${anzahl} Testdateien muss die Frist mit 10 s je Datei und Runde ${erwartet} Minuten betragen`);
  });
}

test("Dateien ohne Testdatei und Web-Testdateien: nur Testdateien zählen, Web-Tests gehören dazu", () => {
  const nichtTests = ["src/a.js", "tools/x.mjs", "test/b/hilfe.js", "docs/a.md"];
  assert.equal(fristMit([...testdateien(6), ...nichtTests]).minuten, "15", "Nicht-Testdateien dürfen nicht zählen: 6 Testdateien ergeben 15 Minuten");
  assert.equal(fristMit([...testdateien(6), "apps/web/test/neu.test.js"]).minuten, "17", "Eine Web-Testdatei zählt mit: 7 Testdateien ergeben 17 Minuten");
});

test("Der Wiederholungsschritt der Rotprobe nimmt seine Frist aus der berechneten Ausgabe, der Job deckelt sie nicht", () => {
  const job = parse(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8")).jobs.rotprobe;
  const frist = job.steps.find((schritt) => String(schritt.run).includes("pruefen.mjs wiederholung-frist"));
  const wiederholung = job.steps.find((schritt) => String(schritt.run).includes("pruefen.mjs wiederholung --basis"));
  assert.match(String(frist.run), /minuten=\$\(node tools\/pruefen\.mjs wiederholung-frist --basis "\$BASIS"\)/);
  assert.equal(wiederholung["timeout-minutes"], `\${{ fromJSON(steps.${frist.id}.outputs.minuten) }}`);
  assert.ok(job["timeout-minutes"] > FRIST_BEI_25_DATEIEN, `Die Job-Grenze der Rotprobe muss über der Frist für 25 Dateien (${FRIST_BEI_25_DATEIEN} Minuten) liegen`);
});
