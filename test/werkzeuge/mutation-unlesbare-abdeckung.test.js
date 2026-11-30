import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const AUSFUEHRBAR = 0o755;
const ABGESCHNITTEN = "test/abgeschnitten.test.js";
const QUELLE = [
  "const stryMutAct_9fa48 = () => false;",
  "export function eins() {",
  '  return stryMutAct_9fa48("1") ? 0 : 1;',
  "}",
  "export function zwei() {",
  '  return stryMutAct_9fa48("2") ? 0 : 2;',
  "}",
  "",
].join("\n");
const TESTLAUF = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'import { join, resolve } from "node:path";',
  'import { pathToFileURL } from "node:url";',
  "const datei = process.argv[3];",
  'const quelle = await import(pathToFileURL(resolve("src/quelle.mjs")));',
  'if (datei !== "test/keins.test.js") quelle.eins();',
  `if (datei === "${ABGESCHNITTEN}") {`,
  "  mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });",
  '  const rest = join(process.env.NODE_V8_COVERAGE, "coverage-1-0-0.json");',
  "  if (process.env.REST === \"ordner\") mkdirSync(rest);",
  "  else writeFileSync(rest, process.env.REST);",
  "}",
  "",
].join("\n");
const STRYKER_ATTRAPPE = [
  'import { spawnSync } from "node:child_process";',
  'import { readFileSync, writeFileSync } from "node:fs";',
  "const konfiguration = JSON.parse(readFileSync(process.argv[4], 'utf8'));",
  "const [befehl, ...argumente] = konfiguration.commandRunner.command.split(' ');",
  'const lauf = spawnSync(befehl, argumente.map((teil) => (teil === "tools/pruefen.mjs" ? process.env.PRUEFEN_PFAD : teil)), { encoding: "utf8" });',
  "writeFileSync(konfiguration.jsonReporter.fileName, JSON.stringify({ files: {} }));",
  "if (lauf.status !== 0) process.stderr.write(lauf.stdout + lauf.stderr);",
  "process.exitCode = lauf.status;",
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

function probeRepo(arbeit) {
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, "src/quelle.mjs", "export {};\n");
  for (const datei of [ABGESCHNITTEN, "test/keins.test.js", "test/misst.test.js"]) legeAn(ordner, datei, "");
  legeAn(ordner, "test/testbaenke-run.mjs", TESTLAUF);
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  const basis = imRepo(ordner, "rev-parse", "HEAD");
  legeAn(ordner, "src/quelle.mjs", QUELLE);
  return { ordner, basis };
}

function zaehlen(rest, pruefe) {
  const arbeit = mkdtempSync(join(tmpdir(), "mutation-unlesbar-"));
  try {
    const { ordner, basis } = probeRepo(arbeit);
    const npx = join(arbeit, "bin/npx");
    legeAn(arbeit, "stryker.mjs", STRYKER_ATTRAPPE);
    legeAn(arbeit, "bin/npx", `#!/bin/sh\nnode "${join(arbeit, "stryker.mjs")}" "$@"\n`);
    chmodSync(npx, AUSFUEHRBAR);
    const umgebung = umgebungOhneGit({
      PATH: `${dirname(npx)}${delimiter}${process.env.PATH}`,
      TEIL: "0",
      TEILE: "1",
      MUTATION_ABDECKUNG: join(arbeit, "abdeckung"),
      PRUEFEN_PFAD: PRUEFEN,
      REST: rest,
    });
    delete umgebung.__STRYKER_ACTIVE_MUTANT__;
    delete umgebung.GITHUB_OUTPUT;
    const lauf = spawnSync(process.execPath, [PRUEFEN, "mutation", "--zaehlen", "--basis", basis], { cwd: ordner, env: umgebung, encoding: "utf8" });
    const abdeckung = () => JSON.parse(readFileSync(join(arbeit, "abdeckung/0.json"), "utf8"));
    pruefe({ status: lauf.status, ausgabe: lauf.stdout + lauf.stderr, abdeckung });
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

const zeilenMit = (ausgabe, datei) => ausgabe.split("\n").filter((zeile) => zeile.includes(datei));

test("Eine abgeschnittene Abdeckungsdatei lässt die Testdatei ungefiltert und wird genannt; die übrigen werden gemessen", () => {
  zaehlen('{"result":[{"scriptId":"7"', ({ status, ausgabe, abdeckung }) => {
    assert.equal(status, 0, ausgabe);
    assert.deepEqual(abdeckung(), { [ABGESCHNITTEN]: null, "test/keins.test.js": [], "test/misst.test.js": ["1"] });
    assert.equal(zeilenMit(ausgabe, ABGESCHNITTEN).length, 1, ausgabe);
    assert.match(zeilenMit(ausgabe, ABGESCHNITTEN)[0], /Abdeckung unlesbar.*ungefiltert/);
    assert.deepEqual(zeilenMit(ausgabe, "test/keins.test.js"), []);
    assert.deepEqual(zeilenMit(ausgabe, "test/misst.test.js"), []);
  });
});

test("Eine leere Abdeckungsdatei zählt wie eine abgeschnittene", () => {
  zaehlen("", ({ status, ausgabe, abdeckung }) => {
    assert.equal(status, 0, ausgabe);
    assert.equal(abdeckung()[ABGESCHNITTEN], null);
    assert.equal(zeilenMit(ausgabe, ABGESCHNITTEN).length, 1, ausgabe);
  });
});

test("Lesbare Abdeckungsdateien werden gemessen, ohne Meldung", () => {
  zaehlen('{"result":[]}', ({ status, ausgabe, abdeckung }) => {
    assert.equal(status, 0, ausgabe);
    assert.deepEqual(abdeckung(), { [ABGESCHNITTEN]: ["1"], "test/keins.test.js": [], "test/misst.test.js": ["1"] });
    assert.doesNotMatch(ausgabe, /Abdeckung unlesbar/);
  });
});

test("Ein anderer Lesefehler als abgeschnittenes JSON bleibt rot", () => {
  zaehlen("ordner", ({ status, ausgabe }) => {
    assert.notEqual(status, 0, ausgabe);
    assert.match(ausgabe, /EISDIR/);
  });
});
