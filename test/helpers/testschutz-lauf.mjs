import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { TESTSCHUTZ_GITHUB_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ATTRAPPE = pathToFileURL(join(WURZEL, "test", "helpers", "testschutz-github-attrappe.mjs")).href;
const LAUF_FRIST_MS = 60_000;
export const PR = 41;
export const ISSUE = 7231;
export const APP = "sundartha-pruefer[bot]";
export const FREIGEBER = ["Antonio20045", "jonas986"];
export const LANGE_VORHER = "2020-01-01T00:00:00Z";
export const SATZ = "Der Testschutz gibt nur noch über das Zitat des Issue-Satzes frei.";
export const ZITAT_ABSCHNITT = `## Geänderte bestehende Testerwartung\n\n> ${SATZ}\n`;
const TESTDATEI = "test/anrufe/beispiel.test.js";
const CODEDATEI = "src/beispiel.js";

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function schreibe(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
}

function kopfDateien({ bestehendGeaendert, mitCode }) {
  const test = bestehendGeaendert ? "erwartung neu\nzweite\n" : "erwartung alt\nzweite\nergaenzt\n";
  return mitCode ? { [TESTDATEI]: test, [CODEDATEI]: "export const wert = 2;\n" } : { [TESTDATEI]: test };
}

export function labelVon(login, event = "labeled") {
  return { event, actor: { login }, label: { name: "verhalten-geaendert" }, created_at: LANGE_VORHER };
}

export function issueMitSatz(autor = "Antonio20045") {
  return { [ISSUE]: { number: ISSUE, body: `Absicht\n\n${SATZ}\n`, user: { login: autor }, updated_at: LANGE_VORHER } };
}

export function testschutzLauf({ bestehendGeaendert = true, mitCode = false, prText = `Refs #${ISSUE}`, ereignisse = [], issues = issueMitSatz(), rechte = { Antonio20045: "admin" } } = {}) {
  const ordner = mkdtempSync(join(tmpdir(), "testschutz-lauf-"));
  try {
    git(ordner, "init", "-q");
    schreibe(ordner, { [TESTDATEI]: "erwartung alt\nzweite\n", [CODEDATEI]: "export const wert = 1;\n" });
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    schreibe(ordner, kopfDateien({ bestehendGeaendert, mitCode }));
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "kopf");
    const ereignisDatei = join(ordner, ".git", "ereignis.json");
    const lageDatei = join(ordner, ".git", "lage.json");
    writeFileSync(ereignisDatei, JSON.stringify({ pull_request: { number: PR, base: { sha: basis } } }));
    writeFileSync(lageDatei, JSON.stringify({ pr: PR, prText, ereignisse, issues, kommentare: {}, rechte }));
    const ergebnis = spawnSync(process.execPath, ["--import", ATTRAPPE, join(WURZEL, "tools", "testschutz.mjs")], {
      cwd: ordner,
      encoding: "utf8",
      timeout: LAUF_FRIST_MS,
      env: { ...gitUmgebung(), GITHUB_EVENT_PATH: ereignisDatei, GITHUB_TOKEN: TESTSCHUTZ_GITHUB_TOKEN, GITHUB_REPOSITORY: "sundartha/hermes", TESTSCHUTZ_LAGE: lageDatei },
    });
    return { status: ergebnis.status, ausgabe: `${ergebnis.stdout}${ergebnis.stderr}`, zeilen: ergebnis.stdout.split("\n") };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}
