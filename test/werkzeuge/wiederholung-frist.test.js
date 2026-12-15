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

const FRIST_BEI_120_DATEIEN = 25;

const TABELLE = [
  [0, "15"],
  [25, "15"],
  [60, "15"],
  [66, "16"],
  [120, "25"],
];

for (const [anzahl, erwartet] of TABELLE) {
  test(`Frist der Wiederholung bei ${anzahl} Testdateien: ${erwartet} Minuten`, () => {
    const { status, minuten } = fristMit(testdateien(anzahl));
    assert.equal(status, 0);
    assert.equal(minuten, erwartet, `Bei ${anzahl} Testdateien muss die Frist für einen Durchgang mit 10 s je Datei, plus 5 Minuten, mindestens 15, ${erwartet} Minuten betragen`);
  });
}

test("Dateien ohne Testdatei und Web-Testdateien: nur Testdateien zählen, Web-Tests gehören dazu", () => {
  const nichtTests = ["src/a.js", "tools/x.mjs", "test/b/hilfe.js", "docs/a.md"];
  assert.equal(fristMit([...testdateien(66), ...nichtTests]).minuten, "16", "Nicht-Testdateien dürfen nicht zählen: 66 Testdateien ergeben 16 Minuten");
  assert.equal(fristMit([...testdateien(66), "apps/web/test/neu.test.js"]).minuten, "17", "Eine Web-Testdatei zählt mit: 67 Testdateien ergeben 17 Minuten");
});

test("Der Wiederholungsschritt im Job wiederholung nimmt seine Frist aus der berechneten Ausgabe, der Job deckelt sie nicht", () => {
  const job = parse(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8")).jobs.wiederholung;
  assert.ok(job, "ci.yml hat einen Job wiederholung");
  const frist = job.steps.find((schritt) => String(schritt.run).includes("pruefen.mjs wiederholung-frist"));
  const wiederholung = job.steps.find((schritt) => String(schritt.run).includes("pruefen.mjs wiederholung --basis"));
  assert.match(String(frist.run), /minuten=\$\(node tools\/pruefen\.mjs wiederholung-frist --basis "\$BASIS"\)/);
  assert.equal(wiederholung["timeout-minutes"], `\${{ fromJSON(steps.${frist.id}.outputs.minuten) }}`);
  assert.ok(job["timeout-minutes"] > FRIST_BEI_120_DATEIEN, `Die Job-Grenze der Wiederholung muss über der Frist für 120 Dateien (${FRIST_BEI_120_DATEIEN} Minuten) liegen`);
});
