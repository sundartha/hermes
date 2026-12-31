import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { runnerUmgebung } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WERKZEUG = resolve(WURZEL, "tools/testverteilung.mjs");
const ZEITGRENZE_MS = 120_000;
const MUSTER = "maschine/**/*.test.mjs erweiterung/test/*.test.js";

const ordner = [];
after(() => {
  for (const pfad of ordner) rmSync(pfad, { recursive: true, force: true });
});

function sauberesUmfeld() {
  return runnerUmgebung();
}

function repo(dateien) {
  const pfad = mkdtempSync(join(tmpdir(), "testverteilung-aufruf-"));
  ordner.push(pfad);
  for (const [datei, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(pfad, datei)), { recursive: true });
    writeFileSync(join(pfad, datei), inhalt);
  }
  execFileSync("git", ["init", "-q"], { cwd: pfad, env: sauberesUmfeld() });
  execFileSync("git", ["add", "-A"], { cwd: pfad, env: sauberesUmfeld() });
  return pfad;
}

async function werkzeug(argumente, { cwd, muster }) {
  const lauf = await skriptLauf(`testverteilung.mjs ${argumente[0]}`, [process.execPath, WERKZEUG, ...argumente], { cwd, env: { ...sauberesUmfeld(), TESTDATEIEN_MUSTER: muster } });
  return { status: lauf.status, ausgabe: lauf.stdout, fehler: lauf.stderr };
}

test("liste mit TESTDATEIEN_MUSTER nennt genau die Testdateien des Musters im aufrufenden Repo, auch ohne Ordner test/", { timeout: ZEITGRENZE_MS }, async () => {
  const pfad = repo({ "maschine/a/x.test.mjs": "", "maschine/y.test.mjs": "", "erweiterung/test/z.test.js": "", "erweiterung/w.test.js": "", "maschine/hilfe.mjs": "" });
  const lauf = await werkzeug(["liste"], { cwd: pfad, muster: MUSTER });
  assert.equal(lauf.status, 0, `liste endet mit 0 ohne Aufruf von widget-browser; stderr: ${lauf.fehler}`);
  const zeilen = lauf.ausgabe.split("\n");
  const liste = zeilen.filter(Boolean).sort();
  assert.deepEqual(liste, ["erweiterung/test/z.test.js", "maschine/a/x.test.mjs", "maschine/y.test.mjs"], "Genau die Testdateien, die das Muster trifft");
});
