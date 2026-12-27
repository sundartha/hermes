import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { saubereUmgebung, testlaufMessen } from "./abdeckung-im-plan.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const ERGEBNISZEILE = /^(\S+):(\d+)\/(\d+) (.+?) → (.*?) (\S*) \(\d+ s, (\d+) Läufe\)$/gm;
const NICHT_EINGECHECKT = ["node_modules", ".pruefung", ""].join("\n");

export const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
export const TESTLAUF = "test/testbaenke-run.mjs";
export const IM_TESTLAUF = pathToFileURL(join(import.meta.dirname, "mutation-im-testlauf.mjs")).href;
export const MIT_GESTELLTER_UHR = ["--import", join(WURZEL, "test/werkzeuge/gestellte-uhr.mjs")];
export const ZEITGRENZE = { timeout: 240_000 };

export const AUFZEICHNENDER_TESTLAUF = `import { merkeLauf } from ${JSON.stringify(IM_TESTLAUF)};
merkeLauf();
`;
export const TESTLAUF_IMPORTIERT_TESTDATEI = 'await import(`../${process.argv[3]}`);\n';

export function imRepo(repo, ...argumente) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: repo, env: saubereUmgebung(), encoding: "utf8" }).trim();
}

export function legeAn(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
}

function paketeAnlegen(ordner, pakete) {
  if (pakete === undefined) symlinkSync(join(WURZEL, "node_modules"), ordner, "dir");
  else legeAn(ordner, pakete);
}

function probeAnlegen(arbeit, { vorher, nachher, pakete }) {
  const probe = { arbeit, repo: join(arbeit, "repo"), merk: join(arbeit, "merk"), temp: join(arbeit, "temp"), ablage: join(arbeit, "ablage"), stellen: join(arbeit, "stellen/mutanten.json") };
  for (const ordner of [probe.repo, probe.merk, probe.temp, probe.ablage]) mkdirSync(ordner);
  imRepo(probe.repo, "init", "-q");
  paketeAnlegen(join(probe.repo, "node_modules"), pakete);
  legeAn(probe.repo, { ".gitignore": NICHT_EINGECHECKT, "package.json": JSON.stringify({ type: "module" }), [TESTLAUF]: AUFZEICHNENDER_TESTLAUF, ...vorher });
  imRepo(probe.repo, "add", "--", ".");
  imRepo(probe.repo, "commit", "-q", "-m", "basis");
  legeAn(probe.repo, nachher);
  return { ...probe, basis: imRepo(probe.repo, "rev-parse", "HEAD") };
}

export async function mitProbe(dateien, ablauf) {
  const arbeit = realpathSync(mkdtempSync(join(tmpdir(), "mutation-probe-")));
  try {
    return await ablauf(probeAnlegen(arbeit, dateien));
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

export function probeUmgebung({ repo, merk, temp }, zusatz = {}) {
  return saubereUmgebung({ TMPDIR: temp, PROBE_REPO: repo, PROBE_MERK: merk, NODE_DISABLE_COMPILE_CACHE: "1", TEST_TIEFE: "1", ...zusatz });
}

export function werkzeugLauf(probe, argumente, { umgebung, node = [] } = {}) {
  return skriptLauf(`pruefen.mjs ${argumente.join(" ")}`, [process.execPath, ...node, PRUEFEN, ...argumente, "--basis", probe.basis], { cwd: probe.repo, env: probeUmgebung(probe, umgebung) });
}

export async function mutation(probe, optionen) {
  const lauf = await werkzeugLauf(probe, ["mutation"], optionen);
  const ergebnisse = [...lauf.stdout.matchAll(ERGEBNISZEILE)].map(([, datei, zeile, nummer, fehler, ergebnis, test, laeufe]) => ({ nummer, stelle: `${datei}:${zeile}`, fehler, ergebnis, test, laeufe: Number(laeufe) }));
  if (ergebnisse.length === 0) throw new Error(`mutation nennt kein Ergebnis zu einem eingebauten Fehler, Ausgabe:\n${lauf.ausgabe}`);
  return { ...lauf, ergebnisse };
}

export async function mutationMitGestellterUhr(probe, umgebung = {}) {
  const ordner = mkdtempSync("/tmp/uhr-");
  try {
    return await mutation(probe, { umgebung: { ...umgebung, PROBE_UHR: join(ordner, "uhr") }, node: MIT_GESTELLTER_UHR });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

export async function zaehlen(probe) {
  const githubOutput = join(probe.arbeit, "github-output.txt");
  const lauf = await werkzeugLauf(probe, ["mutation", "--zaehlen"], { umgebung: { MUTANTEN_STELLEN: probe.stellen, GITHUB_OUTPUT: githubOutput } });
  if (lauf.status !== 0) throw new Error(`mutation --zaehlen ist rot, Ausgabe:\n${lauf.ausgabe}`);
  return { ...lauf, stellen: JSON.parse(readFileSync(probe.stellen, "utf8")), githubOutput: readFileSync(githubOutput, "utf8") };
}

export function messen({ repo, basis, ablage }, dateien, teil) {
  return testlaufMessen({ repo, basis, dateien, ablage, teil });
}

export async function mutationNachMessung(probe) {
  await zaehlen(probe);
  return mutation(probe, { umgebung: { MUTANTEN_STELLEN: probe.stellen, MUTATION_ABDECKUNG: probe.ablage } });
}

export function gemerkt({ merk }, name) {
  const pfad = join(merk, name);
  return existsSync(pfad) ? readFileSync(pfad, "utf8").split("\n").slice(0, -1) : [];
}

export function gelaufen(probe) {
  return gemerkt(probe, "laeufe.jsonl").map((zeile) => JSON.parse(zeile));
}

export function testsJeFehler(probe) {
  const jeFehler = Map.groupBy(gelaufen(probe), ({ fehlerzeile }) => fehlerzeile);
  return Object.fromEntries([...jeFehler].map(([zeile, laeufe]) => [zeile, laeufe.map(({ testdatei }) => testdatei).sort()]));
}

export function quelldateien({ repo }) {
  const namen = readdirSync(join(repo, "src"), { recursive: true, withFileTypes: true }).filter((eintrag) => eintrag.isFile()).map((eintrag) => join(eintrag.parentPath, eintrag.name));
  return Object.fromEntries(namen.sort().map((pfad) => [pfad.slice(repo.length + 1), readFileSync(pfad, "utf8")]));
}
