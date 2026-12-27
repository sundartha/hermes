import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const TESTLAUF = resolve(WURZEL, "test/testbaenke-run.mjs");
const FREMDE_UMGEBUNG = ["__STRYKER_ACTIVE_MUTANT__", "MUTATION_PLAN", "MUTANTEN_ZAEHLEN", "MUTATION_ABDECKUNG", "MUTANTEN_STELLEN", "TESTABDECKUNG_DATEI", "TESTDAUER_DATEI", "TEIL", "TEILE", "NODE_V8_COVERAGE", "NODE_TEST_CONTEXT", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "PR_TEXT", "BASIS", "TESTFEHLER_DATEI", "TESTS_ZWEITER_LAUF", "TEST_TIEFE"];

export function saubereUmgebung(zusatz = {}) {
  const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && !FREMDE_UMGEBUNG.includes(name)));
  return { ...umgebung, ...zusatz };
}

export async function testlaufMessen({ repo, basis, dateien, ablage, teil = 1 }) {
  mkdirSync(ablage, { recursive: true });
  const ziel = join(ablage, `abdeckung-${teil}.json`);
  const umgebung = saubereUmgebung({ NODE_ENV: "test", BASIS: basis, TESTABDECKUNG_DATEI: ziel, TESTDAUER_DATEI: join(ablage, `dauer-${teil}.json`) });
  const lauf = await skriptLauf(`testbaenke-run.mjs regression ${dateien.join(" ")}`, [process.execPath, TESTLAUF, "regression", ...dateien, "--", "--test-concurrency=4"], { cwd: repo, env: umgebung });
  const protokoll = join(repo, ".pruefung/regression.log");
  const ausgabe = `${lauf.stdout}${lauf.stderr}${existsSync(protokoll) ? readFileSync(protokoll, "utf8") : ""}`;
  return { status: lauf.status, ausgabe, abdeckung: existsSync(ziel) ? JSON.parse(readFileSync(ziel, "utf8")) : undefined };
}

export function eintrag(wert, schluessel) {
  if (wert === null || typeof wert !== "object") return undefined;
  if (Object.hasOwn(wert, schluessel)) return wert[schluessel];
  return Object.values(wert).map((innen) => eintrag(innen, schluessel)).find((gefunden) => gefunden !== undefined);
}
