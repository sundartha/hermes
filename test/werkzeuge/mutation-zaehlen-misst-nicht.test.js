import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { saubereUmgebung } from "../helpers/abdeckung-im-plan.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const AUSFUEHRBAR = 0o755;
const ZEITGRENZE_MS = 120_000;
const TESTDATEIEN = ["test/eins.test.js", "test/zwei.test.js"];
const QUELLE = ["const stryMutAct_9fa48 = () => false;", "export function eins() {", '  return stryMutAct_9fa48("1") ? 0 : 1;', "}", ""].join("\n");
const AUFZEICHNENDER_TESTLAUF = ['import { appendFileSync } from "node:fs";', 'appendFileSync("gestartet.txt", `${process.argv[3]}\\n`);', ""].join("\n");
const STRYKER_ATTRAPPE = [
  'import { spawnSync } from "node:child_process";',
  'import { readFileSync, writeFileSync } from "node:fs";',
  'const konfiguration = JSON.parse(readFileSync(process.argv[4], "utf8"));',
  'const [befehl, ...argumente] = konfiguration.commandRunner.command.split(" ");',
  'const lauf = spawnSync(befehl, argumente.map((teil) => (teil === "tools/pruefen.mjs" ? process.env.PRUEFEN_PFAD : teil)), { stdio: "inherit" });',
  'const mutant = { id: "1", mutatorName: "BooleanLiteral", replacement: "true", status: "Survived", location: { start: { line: 3, column: 10 }, end: { line: 3, column: 30 } } };',
  'writeFileSync(konfiguration.jsonReporter.fileName, JSON.stringify({ files: { "src/quelle.mjs": { mutants: [mutant] } } }));',
  "process.exitCode = lauf.status;",
  "",
].join("\n");

const ordner = [];
after(() => {
  for (const pfad of ordner) rmSync(pfad, { recursive: true, force: true });
});

function neuerOrdner() {
  const pfad = realpathSync(mkdtempSync(join(tmpdir(), "zaehlen-misst-nicht-")));
  ordner.push(pfad);
  return pfad;
}

function legeAn(wurzel, pfad, inhalt) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), inhalt);
}

function imRepo(repo, ...argumente) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: repo, env: saubereUmgebung(), encoding: "utf8" }).trim();
}

function probe() {
  const arbeit = neuerOrdner();
  const repo = join(arbeit, "repo");
  mkdirSync(repo);
  imRepo(repo, "init", "-q");
  legeAn(repo, "package.json", JSON.stringify({ type: "module" }));
  legeAn(repo, "src/quelle.mjs", "export {};\n");
  legeAn(repo, "test/testbaenke-run.mjs", AUFZEICHNENDER_TESTLAUF);
  for (const datei of TESTDATEIEN) legeAn(repo, datei, "");
  imRepo(repo, "add", "--", ".");
  imRepo(repo, "commit", "-q", "-m", "basis");
  const basis = imRepo(repo, "rev-parse", "HEAD");
  legeAn(repo, "src/quelle.mjs", QUELLE);
  legeAn(arbeit, "stryker.mjs", STRYKER_ATTRAPPE);
  legeAn(arbeit, "bin/npx", `#!/bin/sh\nexec node "${join(arbeit, "stryker.mjs")}" "$@"\n`);
  chmodSync(join(arbeit, "bin/npx"), AUSFUEHRBAR);
  return { arbeit, repo, basis, abdeckung: join(arbeit, "abdeckung") };
}

function teilDateien(abdeckung) {
  return existsSync(abdeckung) ? readdirSync(abdeckung).filter((name) => /^\d+\.json$/.test(name)) : [];
}

test("mutant mit MUTANTEN_ZAEHLEN und MUTATION_ABDECKUNG startet keine Testdatei und schreibt keine Datei <teil>.json", { timeout: ZEITGRENZE_MS }, async () => {
  const { arbeit, repo, abdeckung } = probe();
  const plan = join(arbeit, "plan.json");
  writeFileSync(plan, JSON.stringify({ tests: TESTDATEIEN, dateien: ["src/quelle.mjs"], eingebettete: {}, abdeckung: {}, protokoll: join(arbeit, "protokoll.jsonl"), basisRot: join(arbeit, "basis-rot.json") }));
  const umgebung = saubereUmgebung({ TEIL: "0", TEILE: "1", MUTANTEN_ZAEHLEN: "1", MUTATION_ABDECKUNG: abdeckung, MUTATION_PLAN: plan });
  const lauf = await skriptLauf("pruefen.mjs mutant", [process.execPath, PRUEFEN, "mutant"], { cwd: repo, env: umgebung });
  assert.equal(lauf.status, 0, `${lauf.stdout}${lauf.stderr}`);
  assert.equal(existsSync(join(repo, "gestartet.txt")), false, "Der Probelauf von Stryker beim Zählen startet keine Testdatei mehr");
  assert.deepEqual(teilDateien(abdeckung), [], "Der Probelauf beim Zählen schreibt keine Abdeckungsdatei <teil>.json mehr");
});

test("mutation --zaehlen mit MUTATION_ABDECKUNG zählt nur: keine Testdatei läuft, keine Datei <teil>.json entsteht", { timeout: ZEITGRENZE_MS }, async () => {
  const { arbeit, repo, basis, abdeckung } = probe();
  const ausgabeDatei = join(arbeit, "github-output.txt");
  const umgebung = saubereUmgebung({ PATH: `${join(arbeit, "bin")}${delimiter}${process.env.PATH}`, PRUEFEN_PFAD: PRUEFEN, MUTATION_ABDECKUNG: abdeckung, GITHUB_OUTPUT: ausgabeDatei });
  const lauf = await skriptLauf("pruefen.mjs mutation --zaehlen", [process.execPath, PRUEFEN, "mutation", "--zaehlen", "--basis", basis], { cwd: repo, env: umgebung });
  const ausgabe = `${lauf.stdout}${lauf.stderr}`;
  assert.equal(lauf.status, 0, ausgabe);
  assert.match(ausgabe, /^1 Mutanten, 1 Teile$/m);
  assert.equal(existsSync(join(repo, "gestartet.txt")), false, "mutation --zaehlen startet keine Testdatei mehr, auch wenn MUTATION_ABDECKUNG gesetzt ist");
  assert.deepEqual(teilDateien(abdeckung), [], "mutation --zaehlen schreibt keine Abdeckungsdatei <teil>.json mehr");
});
