import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

import { Instrumenter } from "@stryker-mutator/instrumenter";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = resolve(WURZEL, "tools/pruefen.mjs");
const TESTLAUF = resolve(WURZEL, "test/testbaenke-run.mjs");
const ABDECKUNG_VARIABLE = "TESTABDECKUNG_DATEI";
const STELLEN_VARIABLE = "MUTANTEN_STELLEN";
const AUSFUEHRBAR = 0o755;
const PROZESS_FRIST_MS = 240_000;
const TEILE_BEI_DREI_MUTANTEN = [1, 2];
const ZEILE_PLUS_IN_EINS = 2;
const ZEILE_MINUS_IN_ZWEI = 5;
const ZEILE_MAL_IN_DREI = 2;
const ZEILEN_DAVOR_NACH_VERSCHIEBUNG = 1;
const FREMDE_UMGEBUNG = ["__STRYKER_ACTIVE_MUTANT__", "MUTATION_PLAN", "MUTANTEN_ZAEHLEN", "MUTATION_ABDECKUNG", STELLEN_VARIABLE, ABDECKUNG_VARIABLE, "TESTDAUER_DATEI", "TEIL", "TEILE", "NODE_V8_COVERAGE", "NODE_TEST_CONTEXT", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "PR_TEXT", "BASIS", "TESTFEHLER_DATEI", "TESTS_ZWEITER_LAUF", "TESTABDECKUNG_ARBEIT", "TESTABDECKUNG_TESTDATEI"];
const MESS_VORLADER = /(^|\s)--import=\S*tools\/abdeckung-vorladen\.mjs(?=\s|$)/g;

const QUELLE = ["export function eins(wert) {", "  return wert + 1;", "}", "export function zwei(wert) {", "  return wert - 1;", "}", ""].join("\n");
const ANDERE = ["export function drei(wert) {", "  return wert * 3;", "}", ""].join("\n");
const QUELLE_VERSCHOBEN = `export const vorne = 0;\n${QUELLE}`;

const TESTDATEIEN = {
  "test/eins.test.js": ['import { test } from "node:test";', 'import { eins } from "../src/quelle.mjs";', 'test("eins", () => {', "  eins(1);", "});"],
  "test/zwei-im-kind.test.js": [
    'import assert from "node:assert/strict";',
    'import { spawnSync } from "node:child_process";',
    'import { resolve } from "node:path";',
    'import { test } from "node:test";',
    'import { pathToFileURL } from "node:url";',
    'test("zwei im Kindprozess", () => {',
    '  const adresse = pathToFileURL(resolve("src/quelle.mjs")).href;',
    '  const kind = spawnSync(process.execPath, ["--input-type=module", "-e", `const { zwei } = await import(${JSON.stringify(adresse)}); zwei(1);`], { encoding: "utf8" });',
    "  assert.equal(kind.status, 0, kind.stderr);",
    "});",
  ],
  "test/keins.test.js": ['import { test } from "node:test";', 'test("keins", () => {});'],
  "test/rot.test.js": ['import assert from "node:assert/strict";', 'import { test } from "node:test";', 'import { eins } from "../src/quelle.mjs";', 'test("rot", () => {', "  assert.equal(eins(1), 3);", "});"],
  "test/unlesbar.test.js": [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'import { test } from "node:test";',
    'import { zwei } from "../src/quelle.mjs";',
    'test("unlesbar", () => {',
    "  zwei(1);",
    "  const ziel = process.env.NODE_V8_COVERAGE;",
    "  if (!ziel) return;",
    "  mkdirSync(ziel, { recursive: true });",
    '  writeFileSync(join(ziel, "coverage-1-0-0.json"), \'{"result":[{"scriptId":"7"\');',
    "});",
  ],
  "test/andere.test.js": ['import { test } from "node:test";', 'import { drei } from "../src/andere.mjs";', 'test("drei", () => {', "  drei(1);", "});"],
  "test/neu.test.js": ['import { test } from "node:test";', 'test("neu", () => {});'],
};
const GEMESSEN = Object.keys(TESTDATEIEN).filter((datei) => datei !== "test/neu.test.js");
const ALLE = Object.keys(TESTDATEIEN).sort();
const UNGEFILTERT = ["test/neu.test.js", "test/rot.test.js", "test/unlesbar.test.js"];

const AUFZEICHNENDER_TESTLAUF = ['import { appendFileSync } from "node:fs";', 'appendFileSync("ausgefuehrt.txt", `${process.env.__STRYKER_ACTIVE_MUTANT__ ?? "-"} ${process.argv[3]}\\n`);', ""].join("\n");

const STRYKER_ATTRAPPE = [
  'import { spawnSync } from "node:child_process";',
  'import { readFileSync, writeFileSync } from "node:fs";',
  'const konfiguration = JSON.parse(readFileSync(process.argv[4], "utf8"));',
  'const vorgabe = JSON.parse(readFileSync(process.env.STRYKER_VORGABE, "utf8"));',
  'const [befehl, ...argumente] = konfiguration.commandRunner.command.split(" ");',
  'const aufruf = argumente.map((teil) => (teil === "tools/pruefen.mjs" ? process.env.PRUEFEN_PFAD : teil));',
  'const original = Object.fromEntries(Object.keys(vorgabe.instrumentiert).map((datei) => [datei, readFileSync(datei, "utf8")]));',
  "const umgebung = { ...process.env };",
  "delete umgebung.__STRYKER_ACTIVE_MUTANT__;",
  "try {",
  "  for (const [datei, inhalt] of Object.entries(vorgabe.instrumentiert)) writeFileSync(datei, inhalt);",
  '  spawnSync(befehl, aufruf, { stdio: "inherit", env: umgebung });',
  '  for (const { id } of vorgabe.mutanten) spawnSync(befehl, aufruf, { stdio: "inherit", env: { ...umgebung, __STRYKER_ACTIVE_MUTANT__: id } });',
  "} finally {",
  "  for (const [datei, inhalt] of Object.entries(original)) writeFileSync(datei, inhalt);",
  "}",
  "const files = {};",
  "for (const { datei, ...mutant } of vorgabe.mutanten) {",
  '  files[datei] ??= { language: "javascript", source: original[datei], mutants: [] };',
  '  files[datei].mutants.push({ ...mutant, status: "Survived" });',
  "}",
  'writeFileSync(konfiguration.jsonReporter.fileName, JSON.stringify({ schemaVersion: "2", thresholds: { high: 80, low: 60 }, files }));',
  "",
].join("\n");

const ordner = [];
after(() => {
  for (const pfad of ordner) rmSync(pfad, { recursive: true, force: true });
});

function neuerOrdner() {
  const pfad = realpathSync(mkdtempSync(join(tmpdir(), "abdeckung-aus-testlauf-")));
  ordner.push(pfad);
  return pfad;
}

function ohneMessvorlader(optionen) {
  const rest = optionen.replace(MESS_VORLADER, " ");
  return rest.trim();
}

function saubereUmgebung(zusatz = {}) {
  const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && !FREMDE_UMGEBUNG.includes(name) && name !== "NODE_OPTIONS"));
  const optionen = ohneMessvorlader(process.env.NODE_OPTIONS ?? "");
  return { ...umgebung, ...(optionen ? { NODE_OPTIONS: optionen } : {}), ...zusatz };
}

function imRepo(repo, ...argumente) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: repo, env: saubereUmgebung(), encoding: "utf8" }).trim();
}

function legeAn(wurzel, pfad, inhalt) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), inhalt);
}

function probe() {
  const arbeit = neuerOrdner();
  const repo = join(arbeit, "repo");
  mkdirSync(repo);
  imRepo(repo, "init", "-q");
  legeAn(repo, "package.json", JSON.stringify({ type: "module" }));
  legeAn(repo, "src/quelle.mjs", "export {};\n");
  legeAn(repo, "src/andere.mjs", "export {};\n");
  legeAn(repo, "test/testbaenke-run.mjs", AUFZEICHNENDER_TESTLAUF);
  for (const [pfad, zeilen] of Object.entries(TESTDATEIEN)) legeAn(repo, pfad, [...zeilen, ""].join("\n"));
  imRepo(repo, "add", "--", ".");
  imRepo(repo, "commit", "-q", "-m", "basis");
  const basis = imRepo(repo, "rev-parse", "HEAD");
  legeAn(repo, "src/quelle.mjs", QUELLE);
  legeAn(repo, "src/andere.mjs", ANDERE);
  imRepo(repo, "add", "--", ".");
  imRepo(repo, "commit", "-q", "-m", "pr");
  legeAn(arbeit, "stryker.mjs", STRYKER_ATTRAPPE);
  legeAn(arbeit, "bin/npx", `#!/bin/sh\nexec node "${join(arbeit, "stryker.mjs")}" "$@"\n`);
  chmodSync(join(arbeit, "bin/npx"), AUSFUEHRBAR);
  return { arbeit, repo, basis, testlauf: join(arbeit, "testlauf"), stellen: join(arbeit, "stellen/mutanten.json") };
}

function messen({ repo, basis, testlauf }) {
  mkdirSync(testlauf, { recursive: true });
  const umgebung = saubereUmgebung({ NODE_ENV: "test", BASIS: basis, [ABDECKUNG_VARIABLE]: join(testlauf, "abdeckung-1.json"), TESTDAUER_DATEI: join(testlauf, "dauer-1.json") });
  const lauf = spawnSync(process.execPath, [TESTLAUF, "regression", ...GEMESSEN, "--", "--test-concurrency=4"], { cwd: repo, env: umgebung, encoding: "utf8", timeout: PROZESS_FRIST_MS });
  const protokoll = join(repo, ".pruefung/regression.log");
  const ausgabe = `${lauf.stdout}${lauf.stderr}${existsSync(protokoll) ? readFileSync(protokoll, "utf8") : ""}`;
  assert.notEqual(lauf.status, 0, `Der Testlauf mit der roten Testdatei ist rot: ${ausgabe.slice(-2000)}`);
  const datei = join(testlauf, "abdeckung-1.json");
  assert.ok(existsSync(datei), `Mit ${ABDECKUNG_VARIABLE} schreibt der Testlauf die Abdeckung je Testdatei nach abdeckung-<teil>.json`);
  return { abdeckung: JSON.parse(readFileSync(datei, "utf8")), text: readFileSync(datei, "utf8"), ausgabe };
}

function eintrag(wert, schluessel) {
  if (wert === null || typeof wert !== "object") return undefined;
  if (Object.hasOwn(wert, schluessel)) return wert[schluessel];
  return Object.values(wert).map((innen) => eintrag(innen, schluessel)).find((gefunden) => gefunden !== undefined);
}

const stumm = () => {};
const PROTOKOLL = { debug: stumm, info: stumm, warn: stumm, error: stumm, trace: stumm, fatal: stumm, isDebugEnabled: () => false, isTraceEnabled: () => false, isInfoEnabled: () => false, isWarnEnabled: () => false, isErrorEnabled: () => false, isFatalEnabled: () => false };

async function strykerVorgabe({ arbeit, repo }) {
  const quellen = ["src/quelle.mjs", "src/andere.mjs"].map((name) => ({ name, content: readFileSync(join(repo, name), "utf8"), mutate: true }));
  const { files, mutants } = await new Instrumenter(PROTOKOLL).instrument(quellen, { plugins: null, excludedMutations: [], ignorers: [] });
  const rechnen = mutants.filter(({ mutatorName }) => mutatorName === "ArithmeticOperator");
  const position = ({ line, column }) => ({ line: line + 1, column: column + 1 });
  const vorgabe = {
    instrumentiert: Object.fromEntries(files.map(({ name, content }) => [name, content])),
    mutanten: rechnen.map(({ id, fileName, mutatorName, replacement, location }) => ({ id, datei: fileName, mutatorName, replacement, location: { start: position(location.start), end: position(location.end) } })),
  };
  const pfad = join(arbeit, "stryker-vorgabe.json");
  writeFileSync(pfad, JSON.stringify(vorgabe));
  return { pfad };
}

function mutantenKennungen(vorgabePfad) {
  const { mutanten } = JSON.parse(readFileSync(vorgabePfad, "utf8"));
  const zeile = (datei, nummer) => ({ datei, nummer });
  const anfangszeile = ({ location }) => location.start.line;
  const finde = ({ datei, nummer }) => mutanten.find((mutant) => mutant.datei === datei && anfangszeile(mutant) === nummer).id;
  return { finde, zeile };
}

function werkzeug(probeStand, argumente, zusatz) {
  const umgebung = saubereUmgebung({ PATH: `${join(probeStand.arbeit, "bin")}${delimiter}${process.env.PATH}`, PRUEFEN_PFAD: PRUEFEN, STRYKER_VORGABE: join(probeStand.arbeit, "stryker-vorgabe.json"), ...zusatz });
  const lauf = spawnSync(process.execPath, [PRUEFEN, ...argumente, "--basis", probeStand.basis], { cwd: probeStand.repo, env: umgebung, encoding: "utf8", timeout: PROZESS_FRIST_MS });
  return { status: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
}

function zaehlen(probeStand) {
  mkdirSync(dirname(probeStand.stellen), { recursive: true });
  const ausgabeDatei = join(probeStand.arbeit, "github-output.txt");
  const lauf = werkzeug(probeStand, ["mutation", "--zaehlen"], { [STELLEN_VARIABLE]: probeStand.stellen, GITHUB_OUTPUT: ausgabeDatei });
  assert.equal(lauf.status, 0, `node tools/pruefen.mjs mutation --zaehlen endet mit 0: ${lauf.ausgabe.slice(-2000)}`);
  return { ...lauf, github: existsSync(ausgabeDatei) ? readFileSync(ausgabeDatei, "utf8") : "" };
}

function ausgefuehrt(repo) {
  const datei = join(repo, "ausgefuehrt.txt");
  const jeMutant = {};
  for (const zeile of existsSync(datei) ? readFileSync(datei, "utf8").trim().split("\n") : []) {
    const [mutant, testdatei] = zeile.split(" ");
    (jeMutant[mutant] ??= new Set()).add(testdatei);
  }
  return Object.fromEntries(Object.entries(jeMutant).map(([mutant, dateien]) => [mutant, [...dateien].sort()]));
}

function mutieren(probeStand, testlauf) {
  rmSync(join(probeStand.repo, "ausgefuehrt.txt"), { force: true });
  const lauf = werkzeug(probeStand, ["mutation"], { [STELLEN_VARIABLE]: probeStand.stellen, MUTATION_ABDECKUNG: testlauf, TEIL: "0", TEILE: "1", PR_TEXT: "" });
  return { ...lauf, kandidaten: ausgefuehrt(probeStand.repo) };
}

const sortiert = (liste) => [...liste].sort();

test("Der Testlauf misst je Testdatei die Abdeckung mit Kindprozessen, trägt den Blob-Hash je Quelldatei und setzt rote und unlesbare Testdateien auf null", async () => {
  const probeStand = probe();
  const { abdeckung, text, ausgabe } = messen(probeStand);
  assert.equal(eintrag(abdeckung, "test/rot.test.js"), null, "Eine rote Testdatei steht in abdeckung-<teil>.json mit null");
  assert.equal(eintrag(abdeckung, "test/unlesbar.test.js"), null, "Eine Testdatei mit unlesbarer Abdeckung steht in abdeckung-<teil>.json mit null");
  for (const datei of ["test/eins.test.js", "test/zwei-im-kind.test.js", "test/keins.test.js", "test/andere.test.js"]) {
    const gemessen = eintrag(abdeckung, datei);
    assert.ok(gemessen !== undefined && gemessen !== null, `${datei} ist grün und hat in abdeckung-<teil>.json eine Messung`);
  }
  assert.equal(eintrag(abdeckung, "test/neu.test.js"), undefined, "Eine Testdatei, die nicht lief, hat keinen Eintrag");
  for (const quelle of ["src/quelle.mjs", "src/andere.mjs"]) {
    const blob = imRepo(probeStand.repo, "hash-object", quelle);
    assert.ok(text.includes(blob), `abdeckung-<teil>.json trägt für ${quelle} den Git-Blob-Hash ${blob} ihres Inhalts zur Zeit der Messung`);
  }
  const unlesbar = ausgabe.split("\n").filter((zeile) => /test\/unlesbar\.test\.js: Abdeckung unlesbar \(.+\), ungefiltert/.test(zeile));
  assert.ok(unlesbar.length > 0, "Im Protokoll steht die Zeile test/unlesbar.test.js: Abdeckung unlesbar (<Meldung>), ungefiltert");
});

test("mutation --zaehlen startet keine Testdatei, gibt die Teile aus und schreibt die Stellen der Mutanten", async () => {
  const probeStand = probe();
  const { pfad } = await strykerVorgabe(probeStand);
  const { github } = zaehlen(probeStand);
  assert.equal(existsSync(join(probeStand.repo, "ausgefuehrt.txt")), false, "Das Zählen startet keine Testdatei");
  assert.match(github, new RegExp(`^teile=${JSON.stringify(TEILE_BEI_DREI_MUTANTEN).replace(/[[\]]/g, "\\$&")}$`, "m"), "3 Mutanten ergeben 2 Teile zu höchstens 2 Mutanten");
  assert.ok(existsSync(probeStand.stellen), `mutation --zaehlen schreibt die Stellen der Mutanten nach ${STELLEN_VARIABLE}`);
  const stellen = readFileSync(probeStand.stellen, "utf8");
  for (const { id, datei } of JSON.parse(readFileSync(pfad, "utf8")).mutanten) {
    assert.ok(stellen.includes(`"${id}"`), `Die Stellen nennen den Mutanten ${id}`);
    assert.ok(stellen.includes(datei), `Die Stellen nennen die Datei ${datei}`);
  }
});

test("Unter einem Mutanten laufen genau die Testdateien, die ihn laut Messung ausführen, dazu jede ohne Eintrag oder mit null", async () => {
  const probeStand = probe();
  messen(probeStand);
  const { pfad } = await strykerVorgabe(probeStand);
  const { finde, zeile } = mutantenKennungen(pfad);
  zaehlen(probeStand);
  const { kandidaten, ausgabe } = mutieren(probeStand, probeStand.testlauf);
  const eins = finde(zeile("src/quelle.mjs", ZEILE_PLUS_IN_EINS));
  const zwei = finde(zeile("src/quelle.mjs", ZEILE_MINUS_IN_ZWEI));
  const drei = finde(zeile("src/andere.mjs", ZEILE_MAL_IN_DREI));
  assert.deepEqual(kandidaten[eins], sortiert(["test/eins.test.js", ...UNGEFILTERT]), `wert + 1 in eins: nur die Testdatei, die eins ruft, und die ungefilterten; ${ausgabe.slice(-1500)}`);
  assert.deepEqual(kandidaten[zwei], sortiert(["test/zwei-im-kind.test.js", ...UNGEFILTERT]), "wert - 1 in zwei: die Testdatei, deren Kindprozess zwei ruft, und die ungefilterten");
  assert.deepEqual(kandidaten[drei], sortiert(["test/andere.test.js", ...UNGEFILTERT]), "wert * 3 in drei: nur die Testdatei, die drei ruft, und die ungefilterten");
  assert.doesNotMatch(ausgabe, /Abdeckung zu anderem Stand gemessen/, "Ohne Änderung seit der Messung bleibt jede Quelldatei gefiltert");
});

test("Hat eine Quelldatei seit der Messung einen anderen Blob-Hash, laufen ihre Mutanten ungefiltert und das Protokoll nennt sie; gleiche Dateien bleiben gefiltert", async () => {
  const probeStand = probe();
  messen(probeStand);
  legeAn(probeStand.repo, "src/quelle.mjs", QUELLE_VERSCHOBEN);
  const { pfad } = await strykerVorgabe(probeStand);
  const { finde, zeile } = mutantenKennungen(pfad);
  zaehlen(probeStand);
  const { kandidaten, ausgabe } = mutieren(probeStand, probeStand.testlauf);
  assert.deepEqual(kandidaten[finde(zeile("src/quelle.mjs", ZEILE_PLUS_IN_EINS + ZEILEN_DAVOR_NACH_VERSCHIEBUNG))], ALLE, `wert + 1 in der verschobenen Datei läuft gegen jede Testdatei; ${ausgabe.slice(-1500)}`);
  assert.deepEqual(kandidaten[finde(zeile("src/quelle.mjs", ZEILE_MINUS_IN_ZWEI + ZEILEN_DAVOR_NACH_VERSCHIEBUNG))], ALLE, "wert - 1 in der verschobenen Datei läuft gegen jede Testdatei");
  assert.deepEqual(kandidaten[finde(zeile("src/andere.mjs", ZEILE_MAL_IN_DREI))], sortiert(["test/andere.test.js", ...UNGEFILTERT]), "Die unveränderte Datei bleibt gefiltert");
  const zeilen = ausgabe.split("\n");
  assert.ok(zeilen.some((text) => text.includes("src/quelle.mjs: Abdeckung zu anderem Stand gemessen, ungefiltert")), "Im Protokoll steht src/quelle.mjs: Abdeckung zu anderem Stand gemessen, ungefiltert");
  assert.ok(!zeilen.some((text) => text.includes("src/andere.mjs: Abdeckung zu anderem Stand gemessen")), "Die unveränderte Datei steht nicht im Protokoll");
});

test("Fehlen die Artefakte der Messung, läuft jeder Mutant gegen jede Testdatei", async () => {
  const probeStand = probe();
  const { pfad } = await strykerVorgabe(probeStand);
  const { finde, zeile } = mutantenKennungen(pfad);
  zaehlen(probeStand);
  const { kandidaten } = mutieren(probeStand, join(probeStand.arbeit, "fehlt"));
  for (const [quelle, nummer] of [["src/quelle.mjs", ZEILE_PLUS_IN_EINS], ["src/quelle.mjs", ZEILE_MINUS_IN_ZWEI], ["src/andere.mjs", ZEILE_MAL_IN_DREI]]) {
    assert.deepEqual(kandidaten[finde(zeile(quelle, nummer))], ALLE, `Der Mutant in ${quelle}:${nummer} läuft ohne Messung gegen jede Testdatei`);
  }
});
