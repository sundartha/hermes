import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { test } from "node:test";

import * as github from "../../tools/github.mjs";
import * as ciIssues from "../../tools/testschutz.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const WERKZEUG = join(WURZEL, "tools/testschutz.mjs");
const LAUF_FRIST_MS = 60_000;
const EXIT_OHNE_MODUS = 1;
const MODI = ["--mutation-nach-merge", "--wackler", "--stabil"];

function ohneGithubUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GITHUB_") || name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

test("ci-issues-modi: ein Aufruf ohne Modus endet mit Exit-Code 1 und nennt die drei Modi", () => {
  const lauf = spawnSync(process.execPath, [WERKZEUG], { cwd: WURZEL, env: ohneGithubUmgebung(), encoding: "utf8", timeout: LAUF_FRIST_MS });
  const ausgabe = `${lauf.stdout}${lauf.stderr}`;
  assert.equal(lauf.status, EXIT_OHNE_MODUS, `Ohne Modus endet das Werkzeug mit Exit-Code 1: ${ausgabe}`);
  for (const modus of MODI) assert.ok(ausgabe.includes(modus), `Die Meldung ohne Modus nennt ${modus}: ${ausgabe}`);
  assert.doesNotMatch(ausgabe, /bestehende Tests nur ergänzt/i, "Ohne Modus prüft das Werkzeug keine Tests mehr");
});

test("ci-issues-modi: das Werkzeug der bleibenden Modi exportiert genau deren Funktionen", () => {
  assert.deepEqual(Object.keys(ciIssues).toSorted(), ["mutationNachMerge", "stabilAuswerten", "stabileWacklerSchliessen", "wacklerAuswerten", "wacklerErfassen"].toSorted(), "Das Werkzeug exportiert nur noch die Funktionen der drei Modi");
});

test("ci-issues-modi: tools/github.mjs exportiert genau die Helfer, die übrige Werkzeuge lesen", () => {
  assert.deepEqual(Object.keys(github).toSorted(), ["APPROVERS", "AUTOMATION_LOGIN", "alleSeiten", "api", "apiSenden", "ereignis", "geaenderteDateien", "jobLog"].toSorted(), "tools/github.mjs exportiert nur noch die Helfer für src-Herkunft, Freigabe und die CI-Issues");
});
