import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LAUF_FRIST_MS = 60_000;
const TESTDATEI = "test/anrufe/beispiel.test.js";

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

export function testschutzLauf({ basis, kopf, nachricht = "kopf" }) {
  const ordner = mkdtempSync(join(tmpdir(), "testschutz-lauf-"));
  try {
    git(ordner, "init", "-q");
    schreibe(ordner, { [TESTDATEI]: basis });
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basisSha = git(ordner, "rev-parse", "HEAD");
    schreibe(ordner, { [TESTDATEI]: kopf });
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", nachricht);
    const ereignisDatei = join(ordner, ".git", "ereignis.json");
    const zusammenfassung = join(ordner, ".git", "zusammenfassung.md");
    writeFileSync(ereignisDatei, JSON.stringify({ pull_request: { number: 41, base: { sha: basisSha } } }));
    writeFileSync(zusammenfassung, "");
    const ergebnis = spawnSync(process.execPath, [join(WURZEL, "tools", "testschutz.mjs")], {
      cwd: ordner,
      encoding: "utf8",
      timeout: LAUF_FRIST_MS,
      env: { ...gitUmgebung(), GITHUB_EVENT_PATH: ereignisDatei, GITHUB_STEP_SUMMARY: zusammenfassung },
    });
    return { status: ergebnis.status, ausgabe: `${ergebnis.stdout}${ergebnis.stderr}`, zusammenfassung: readFileSync(zusammenfassung, "utf8") };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}
