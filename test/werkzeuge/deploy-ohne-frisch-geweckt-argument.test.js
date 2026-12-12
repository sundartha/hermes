import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const COMMIT = "a".repeat(40);
const PRODUKTION = "b".repeat(40);

function deployAufrufen(argumente) {
  const ergebnis = spawnSync("node", ["tools/deploy-weg.mjs", "deploy", ...argumente], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
  });
  return ergebnis.stdout + ergebnis.stderr;
}

test("Deploy-Kommando lehnt --frisch-geweckt als unbekanntes Argument ab", () => {
  const ausgabe = deployAufrufen([
    "--commit",
    COMMIT,
    "--produktion",
    PRODUKTION,
    "--frisch-geweckt",
    "ja",
  ]);
  assert.match(ausgabe, /^Aufruf: node tools\/deploy-weg\.mjs /m);
  assert.doesNotMatch(ausgabe, /frisch-geweckt/);
});

test("Deploy-Kommando nimmt commit und produktion ohne frisch-geweckt an", () => {
  const ausgabe = deployAufrufen(["--commit", COMMIT, "--produktion", PRODUKTION]);
  assert.doesNotMatch(ausgabe, /Aufruf:/);
});
