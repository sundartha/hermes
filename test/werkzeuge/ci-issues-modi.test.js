import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import * as github from "../../tools/github.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const WERKZEUG = join(WURZEL, "tools/ci-issues.mjs");
const ALTES_WERKZEUG = join(WURZEL, "tools/testschutz.mjs");
const LAUF_FRIST_MS = 60_000;
const EXIT_OHNE_MODUS = 1;
const MODI = ["--mutation-nach-merge", "--wackler", "--stabil"];

function ohneGithubUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GITHUB_") || name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

test("ci-issues-modi: ein Aufruf ohne Modus endet mit Exit-Code 1 und nennt die drei Modi", () => {
  assert.ok(existsSync(WERKZEUG), "Das Werkzeug der bleibenden Modi liegt unter tools/ci-issues.mjs");
  const lauf = spawnSync(process.execPath, [WERKZEUG], { cwd: WURZEL, env: ohneGithubUmgebung(), encoding: "utf8", timeout: LAUF_FRIST_MS });
  const ausgabe = `${lauf.stdout}${lauf.stderr}`;
  assert.equal(lauf.status, EXIT_OHNE_MODUS, `Ohne Modus endet das Werkzeug mit Exit-Code 1: ${ausgabe}`);
  for (const modus of MODI) assert.ok(ausgabe.includes(modus), `Die Meldung ohne Modus nennt ${modus}: ${ausgabe}`);
  assert.doesNotMatch(ausgabe, /bestehende Tests nur ergänzt/i, "Ohne Modus prüft das Werkzeug keine Tests mehr");
});

async function ladeWerkzeug() {
  try {
    return await import("../../tools/ci-issues.mjs");
  } catch (fehler) {
    assert.fail(`Das Werkzeug der bleibenden Modi liegt unter tools/ci-issues.mjs: ${fehler.message}`);
  }
}

test("ci-issues-modi: das Werkzeug der bleibenden Modi exportiert genau deren Funktionen", async () => {
  const ciIssues = await ladeWerkzeug();
  assert.deepEqual(Object.keys(ciIssues).toSorted(), ["mutationNachMerge", "stabilAuswerten", "stabileWacklerSchliessen", "wacklerAuswerten", "wacklerErfassen"].toSorted(), "Das Werkzeug exportiert nur noch die Funktionen der drei Modi");
});

test("ci-issues-modi: tools/github.mjs exportiert genau die Helfer, die übrige Werkzeuge lesen", () => {
  assert.deepEqual(Object.keys(github).toSorted(), ["APPROVERS", "AUTOMATION_LOGIN", "alleSeiten", "api", "apiSenden", "ereignis", "geaenderteDateien", "jobLog"].toSorted(), "tools/github.mjs exportiert nur noch die Helfer für src-Herkunft, Freigabe und die CI-Issues");
});

test("ci-issues-modi: das Werkzeug heißt tools/ci-issues.mjs, den alten Namen gibt es nicht mehr", () => {
  assert.equal(existsSync(ALTES_WERKZEUG), false, "tools/testschutz.mjs ist in tools/ci-issues.mjs umbenannt und existiert nicht mehr");
  assert.equal(existsSync(WERKZEUG), true, "Das Werkzeug der bleibenden Modi liegt unter tools/ci-issues.mjs");
});
