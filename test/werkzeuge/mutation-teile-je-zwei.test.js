import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const AUSFUEHRBAR = 0o755;
const QUELLE = ["const stryMutAct_9fa48 = () => false;", "export function eins() {", '  return stryMutAct_9fa48("1") ? 0 : 1;', "}", ""].join("\n");
const STRYKER_ATTRAPPE = [
  'import { readFileSync, writeFileSync } from "node:fs";',
  "const konfiguration = JSON.parse(readFileSync(process.argv[4], 'utf8'));",
  "const mutants = Array.from({ length: Number(process.env.ANZAHL) }, (leer, index) => ({ id: String(index) }));",
  "writeFileSync(konfiguration.jsonReporter.fileName, JSON.stringify({ files: { 'src/quelle.mjs': { mutants } } }));",
  "",
].join("\n");

function umgebungOhneGit(zusatz) {
  const eintraege = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
  return { ...Object.fromEntries(eintraege), ...zusatz };
}

function imRepo(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: umgebungOhneGit({}), encoding: "utf8" }).trim();
}

function legeAn(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function zaehle(anzahl) {
  const arbeit = mkdtempSync(join(tmpdir(), "mutation-teile-"));
  try {
    const ordner = join(arbeit, "repo");
    mkdirSync(ordner);
    imRepo(ordner, "init", "-q");
    legeAn(ordner, "src/quelle.mjs", "export {};\n");
    legeAn(ordner, "test/a.test.js", "");
    imRepo(ordner, "add", "--", ".");
    imRepo(ordner, "commit", "-q", "-m", "basis");
    const basis = imRepo(ordner, "rev-parse", "HEAD");
    legeAn(ordner, "src/quelle.mjs", QUELLE);
    legeAn(arbeit, "stryker.mjs", STRYKER_ATTRAPPE);
    legeAn(arbeit, "bin/npx", `#!/bin/sh\nnode "${join(arbeit, "stryker.mjs")}" "$@"\n`);
    chmodSync(join(arbeit, "bin/npx"), AUSFUEHRBAR);
    const ausgabeDatei = join(arbeit, "github-output");
    writeFileSync(ausgabeDatei, "");
    const umgebung = umgebungOhneGit({ PATH: `${join(arbeit, "bin")}${delimiter}${process.env.PATH}`, ANZAHL: String(anzahl), GITHUB_OUTPUT: ausgabeDatei });
    delete umgebung.__STRYKER_ACTIVE_MUTANT__;
    const lauf = spawnSync(process.execPath, [PRUEFEN, "mutation", "--zaehlen", "--basis", basis], { cwd: ordner, env: umgebung, encoding: "utf8" });
    assert.equal(lauf.status, 0, lauf.stdout + lauf.stderr);
    return { ausgabe: lauf.stdout, teile: JSON.parse(readFileSync(ausgabeDatei, "utf8").match(/^teile=(.*)$/m)[1]) };
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

const TABELLE = [
  [1, 1],
  [2, 1],
  [3, 2],
  [4, 2],
  [5, 3],
  [40, 20],
  [41, 20],
  [100, 20],
];

for (const [mutanten, teile] of TABELLE) {
  test(`${mutanten} Mutanten ergeben ${teile} Teile bei höchstens 2 je Teil`, () => {
    const ergebnis = zaehle(mutanten);
    assert.deepEqual(ergebnis.teile, Array.from({ length: teile }, (leer, index) => index + 1));
    assert.match(ergebnis.ausgabe, new RegExp(`^${mutanten} Mutanten, ${teile} Teile$`, "m"));
  });
}

const VOLLER_MUTANT = "({ id: String(index), mutatorName: 'm', replacement: 'r', location: { start: { line: 3, column: 3 }, end: { line: 3, column: 9 } } })";
const STRYKER_ATTRAPPE_VOLL = STRYKER_ATTRAPPE.replace("({ id: String(index) })", VOLLER_MUTANT).replace("{ mutants }", "{ source: readFileSync('src/quelle.mjs', 'utf8'), mutants }");

function meldungenJeTeil(anzahl, teile) {
  const arbeit = mkdtempSync(join(tmpdir(), "mutation-verteilung-"));
  try {
    const ordner = join(arbeit, "repo");
    mkdirSync(ordner);
    imRepo(ordner, "init", "-q");
    legeAn(ordner, "src/quelle.mjs", "export {};\n");
    legeAn(ordner, "test/a.test.js", "");
    imRepo(ordner, "add", "--", ".");
    imRepo(ordner, "commit", "-q", "-m", "basis");
    const basis = imRepo(ordner, "rev-parse", "HEAD");
    legeAn(ordner, "src/quelle.mjs", QUELLE);
    legeAn(arbeit, "stryker.mjs", STRYKER_ATTRAPPE_VOLL);
    legeAn(arbeit, "bin/npx", `#!/bin/sh\nnode "${join(arbeit, "stryker.mjs")}" "$@"\n`);
    chmodSync(join(arbeit, "bin/npx"), AUSFUEHRBAR);
    const umgebung = umgebungOhneGit({ PATH: `${join(arbeit, "bin")}${delimiter}${process.env.PATH}`, ANZAHL: String(anzahl), TEILE: String(teile) });
    delete umgebung.__STRYKER_ACTIVE_MUTANT__;
    return Array.from({ length: teile }, (leer, teil) => {
      const lauf = spawnSync(process.execPath, [PRUEFEN, "mutation", "--basis", basis], { cwd: ordner, env: { ...umgebung, TEIL: String(teil) }, encoding: "utf8" });
      return [...lauf.stdout.matchAll(/^src\/quelle\.mjs:3\/(\d+) /gm)].map(([, id]) => Number(id));
    });
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

for (const [mutanten, teile] of [[3, 2], [5, 3], [40, 20], [41, 20]]) {
  test(`${mutanten} Mutanten verteilen sich auf ${teile} Teile, jeder Teil meldet mindestens einen und keiner doppelt`, () => {
    const jeTeil = meldungenJeTeil(mutanten, teile);
    for (const [teil, ids] of jeTeil.entries()) assert.ok(ids.length >= 1, `Teil ${teil} ist leer`);
    assert.deepEqual(jeTeil.flat().sort((a, b) => a - b), Array.from({ length: mutanten }, (leer, index) => index));
  });
}
