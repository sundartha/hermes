import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = resolve(WURZEL, "tools/pruefen.mjs");
const TESTLAUF = resolve(WURZEL, "test/testbaenke-run.mjs");
const AUSFUEHRBAR = 0o755;
const PROZESS_FRIST_MS = 240_000;
const FREMDE_UMGEBUNG = ["__STRYKER_ACTIVE_MUTANT__", "MUTATION_PLAN", "MUTANTEN_ZAEHLEN", "MUTATION_ABDECKUNG", "MUTANTEN_STELLEN", "TESTABDECKUNG_DATEI", "TESTDAUER_DATEI", "TEIL", "TEILE", "NODE_V8_COVERAGE", "NODE_TEST_CONTEXT", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "PR_TEXT", "BASIS", "TESTFEHLER_DATEI", "TESTS_ZWEITER_LAUF", "TEST_TIEFE"];
const SCHUTZAUFRUF = (kennung) => `stryMutAct_9fa48("${kennung}")`;

const STRYKER_ATTRAPPE = [
  'import { copyFileSync, readFileSync, writeFileSync } from "node:fs";',
  'const konfiguration = JSON.parse(readFileSync(process.argv[4], "utf8"));',
  'const vorgabe = JSON.parse(readFileSync(process.env.ATTRAPPE_VORGABE, "utf8"));',
  "copyFileSync(process.env.MUTATION_PLAN, process.env.ATTRAPPE_PLAN);",
  "const files = {};",
  "for (const { datei, ...mutant } of vorgabe) {",
  "  files[datei] ??= { mutants: [] };",
  "  files[datei].mutants.push(mutant);",
  "}",
  "writeFileSync(konfiguration.jsonReporter.fileName, JSON.stringify({ files }));",
  "",
].join("\n");

export function saubereUmgebung(zusatz = {}) {
  const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && !FREMDE_UMGEBUNG.includes(name)));
  return { ...umgebung, ...zusatz };
}

export function testlaufMessen({ repo, basis, dateien, ablage, teil = 1 }) {
  mkdirSync(ablage, { recursive: true });
  const ziel = join(ablage, `abdeckung-${teil}.json`);
  const umgebung = saubereUmgebung({ NODE_ENV: "test", BASIS: basis, TESTABDECKUNG_DATEI: ziel, TESTDAUER_DATEI: join(ablage, `dauer-${teil}.json`) });
  const lauf = spawnSync(process.execPath, [TESTLAUF, "regression", ...dateien, "--", "--test-concurrency=4"], { cwd: repo, env: umgebung, encoding: "utf8", timeout: PROZESS_FRIST_MS });
  const protokoll = join(repo, ".pruefung/regression.log");
  const ausgabe = `${lauf.stdout}${lauf.stderr}${existsSync(protokoll) ? readFileSync(protokoll, "utf8") : ""}`;
  return { status: lauf.status, ausgabe, abdeckung: existsSync(ziel) ? JSON.parse(readFileSync(ziel, "utf8")) : undefined };
}

export function eintrag(wert, schluessel) {
  if (wert === null || typeof wert !== "object") return undefined;
  if (Object.hasOwn(wert, schluessel)) return wert[schluessel];
  return Object.values(wert).map((innen) => eintrag(innen, schluessel)).find((gefunden) => gefunden !== undefined);
}

function schutzStelle(text, kennung) {
  const anfang = text.indexOf(SCHUTZAUFRUF(kennung));
  if (anfang < 0) throw new Error(`Kein Schutzaufruf für Mutant ${kennung}`);
  const davor = text.slice(0, anfang).split("\n");
  const start = { line: davor.length, column: davor.at(-1).length + 1 };
  return { start, end: { line: start.line, column: start.column + SCHUTZAUFRUF(kennung).length } };
}

function werkzeug({ repo, basis, arbeit }, argumente, zusatz) {
  const umgebung = saubereUmgebung({ PATH: `${join(arbeit, "bin")}${delimiter}${process.env.PATH}`, ATTRAPPE_VORGABE: join(arbeit, "vorgabe.json"), ATTRAPPE_PLAN: join(arbeit, "plan-kopie.json"), ...zusatz });
  const lauf = spawnSync(process.execPath, [PRUEFEN, ...argumente, "--basis", basis], { cwd: repo, env: umgebung, encoding: "utf8", timeout: PROZESS_FRIST_MS });
  return { status: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
}

export function abdeckungImPlan({ repo, basis, arbeit, mutanten, ablage }) {
  mkdirSync(join(arbeit, "bin"), { recursive: true });
  writeFileSync(join(arbeit, "stryker.mjs"), STRYKER_ATTRAPPE);
  writeFileSync(join(arbeit, "bin/npx"), `#!/bin/sh\nexec node "${join(arbeit, "stryker.mjs")}" "$@"\n`);
  chmodSync(join(arbeit, "bin/npx"), AUSFUEHRBAR);
  const vorgabe = mutanten.map(({ datei, kennung }) => ({ datei, id: kennung, mutatorName: "BooleanLiteral", replacement: "true", status: "Survived", location: schutzStelle(readFileSync(join(repo, datei), "utf8"), kennung) }));
  writeFileSync(join(arbeit, "vorgabe.json"), JSON.stringify(vorgabe));
  const stellen = join(arbeit, "stellen/mutanten.json");
  const gezaehlt = werkzeug({ repo, basis, arbeit }, ["mutation", "--zaehlen"], { MUTANTEN_STELLEN: stellen });
  if (gezaehlt.status !== 0) throw new Error(`mutation --zaehlen ist rot: ${gezaehlt.ausgabe.slice(-2000)}`);
  const lauf = werkzeug({ repo, basis, arbeit }, ["mutation"], { MUTANTEN_STELLEN: stellen, MUTATION_ABDECKUNG: ablage, TEIL: "0", TEILE: "1", PR_TEXT: "" });
  const kopie = join(arbeit, "plan-kopie.json");
  if (!existsSync(kopie)) throw new Error(`mutation hat keinen Plan geschrieben: ${lauf.ausgabe.slice(-2000)}`);
  return { abdeckung: JSON.parse(readFileSync(kopie, "utf8")).abdeckung, ausgabe: lauf.ausgabe };
}
