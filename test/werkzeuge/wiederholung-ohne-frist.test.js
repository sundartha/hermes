import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

import * as pruefen from "../../tools/pruefen.mjs";

const PRUEFEN = fileURLToPath(new URL("../../tools/pruefen.mjs", import.meta.url));
const CI = parse(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"));
const MELDUNG_BEI_ROT = "Wiederholung rot: Ein Test, der mit demselben Code mal rot und mal grün ist, wackelt. Behebe die Ursache.";
const ROTE_NPM_ATTRAPPE = "#!/bin/sh\nexit 1\n";

function wiederholungsJob() {
  const job = CI.jobs.wiederholung;
  assert.ok(job, "ci.yml hat einen Job wiederholung");
  return job;
}

test("Der Job wiederholung berechnet keine Frist: kein Schritt ruft wiederholung-frist auf", () => {
  const fristSchritte = wiederholungsJob().steps.filter((schritt) => String(schritt.run ?? "").includes("wiederholung-frist"));
  assert.deepEqual(fristSchritte.map((schritt) => schritt.name), [], "Kein Schritt des Jobs wiederholung darf eine Frist mit wiederholung-frist berechnen");
});

test("Der Wiederholungsschritt und kein anderer Schritt des Jobs wiederholung hat ein eigenes timeout-minutes", () => {
  const schritte = wiederholungsJob().steps;
  const wiederholung = schritte.find((schritt) => String(schritt.run ?? "").includes('node tools/pruefen.mjs wiederholung --basis "$BASIS"'));
  assert.ok(wiederholung, "Der Job wiederholung hat einen Schritt, der die Tests wiederholt");
  assert.equal(Object.hasOwn(wiederholung, "timeout-minutes"), false, "Der Wiederholungsschritt darf kein eigenes timeout-minutes haben, nur die Grenze des Jobs gilt");
  const mitFrist = schritte.filter((schritt) => Object.hasOwn(schritt, "timeout-minutes"));
  assert.deepEqual(mitFrist.map((schritt) => schritt.name), [], "Kein Schritt des Jobs wiederholung darf ein eigenes timeout-minutes haben");
});

test("tools/pruefen.mjs kennt keinen Befehl wiederholung-frist und exportiert keine Funktion wiederholungFrist", () => {
  assert.equal(readFileSync(PRUEFEN, "utf8").includes("wiederholung-frist"), false, "tools/pruefen.mjs darf die Zeichenfolge wiederholung-frist nicht mehr enthalten");
  assert.equal(Object.hasOwn(pruefen, "wiederholungFrist"), false, "tools/pruefen.mjs darf keine Funktion wiederholungFrist mehr exportieren");
});

function git(ordner, ...args) {
  return execFileSync("git", args, { cwd: ordner, encoding: "utf8" }).trim();
}

function schreibe(wurzel, pfad, inhalt) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), inhalt);
}

function roteWiederholung() {
  const ordner = mkdtempSync(join(tmpdir(), "wiederholung-ohne-frist-"));
  try {
    const repo = join(ordner, "repo");
    schreibe(ordner, "bin/npm", ROTE_NPM_ATTRAPPE);
    chmodSync(join(ordner, "bin/npm"), 0o755);
    schreibe(repo, "README.md", "basis\n");
    git(repo, "init", "-q", "-b", "master");
    git(repo, "config", "user.email", "t@example.invalid");
    git(repo, "config", "user.name", "t");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "basis");
    const basis = git(repo, "rev-parse", "HEAD");
    schreibe(repo, "test/b/wackelt.test.js", "neu\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "pr");
    const umgebung = { ...process.env, PATH: `${join(ordner, "bin")}${delimiter}${process.env.PATH}` };
    return spawnSync(process.execPath, [PRUEFEN, "wiederholung", "--basis", basis], { cwd: repo, env: umgebung, encoding: "utf8" });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Ein roter Wiederholungslauf meldet den Wackler, ohne eine Frist zu nennen", () => {
  const { status, stdout } = roteWiederholung();
  assert.equal(status, 1, stdout);
  const zeilen = stdout.split("\n").map((zeile) => zeile.trim());
  assert.ok(zeilen.includes(MELDUNG_BEI_ROT), `Die Meldung bei roter Wiederholung muss genau „${MELDUNG_BEI_ROT}“ lauten, war:\n${stdout}`);
  assert.doesNotMatch(stdout, /Frist/, "Die Meldung bei roter Wiederholung nennt keine Frist");
});
