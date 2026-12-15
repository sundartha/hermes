import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LAUF_FRIST_MS = 60_000;
const PR_NUMMER = 41;

export const APP_LOGIN = "sundartha-agent[bot]";
export const APP_AUTOR = "sundartha-agent[bot] <340129717+sundartha-agent[bot]@users.noreply.github.com>";
export const FREMDER_AUTOR = "t <t@t>";
export const TEST_COMMIT_TITEL = "Tests für #12 Häppchen 1 (rot)";

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_") || name.startsWith("GITHUB_")) delete umgebung[name];
  return umgebung;
}

function lauf(ordner, { programm, args, zusatz = {} }) {
  const ergebnis = spawnSync(process.execPath, [programm, ...args], {
    cwd: ordner,
    encoding: "utf8",
    timeout: LAUF_FRIST_MS,
    env: { ...gitUmgebung(), ...zusatz },
  });
  return { status: ergebnis.status, ausgabe: `${ergebnis.stdout}${ergebnis.stderr}` };
}

export function gitStand() {
  const ordner = mkdtempSync(join(tmpdir(), "testschutz-test-commit-"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
  git("init", "-q", "-b", "master");

  function schreibe(dateien) {
    for (const [pfad, inhalt] of Object.entries(dateien)) {
      if (inhalt === null) {
        rmSync(join(ordner, pfad), { force: true });
        continue;
      }
      mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
      writeFileSync(join(ordner, pfad), inhalt);
    }
  }

  function commit(dateien, { titel = "Bau", autor } = {}) {
    schreibe(dateien);
    git("add", "-A", "--", ".");
    git("commit", "-q", "--allow-empty", ...(autor === undefined ? [] : [`--author=${autor}`]), "-m", titel);
    return git("rev-parse", "HEAD");
  }

  function wechsle(ziel, neuerZweig) {
    git("checkout", "-q", ...(neuerZweig === undefined ? ["--detach", ziel] : ["-b", neuerZweig, ziel]));
  }

  function mergen(anderer, { unsereFassung = false } = {}) {
    git("merge", "-q", "--no-edit", ...(unsereFassung ? ["-s", "ours"] : []), anderer);
    return git("rev-parse", "HEAD");
  }

  function testschutz({ basis, kopf, login }) {
    const vorher = git("rev-parse", "HEAD");
    const githubMerge = git("commit-tree", `${kopf}^{tree}`, "-p", basis, "-p", kopf, "-m", "Merge in die Basis");
    git("checkout", "-q", "--detach", githubMerge);
    const ereignisDatei = join(ordner, ".git", "ereignis.json");
    const zusammenfassung = join(ordner, ".git", "zusammenfassung.md");
    const pullRequest = { number: PR_NUMMER, base: { sha: basis }, ...(login === undefined ? {} : { user: { login } }) };
    writeFileSync(ereignisDatei, JSON.stringify({ pull_request: pullRequest }));
    writeFileSync(zusammenfassung, "");
    try {
      const ergebnis = lauf(ordner, { programm: join(WURZEL, "tools", "testschutz.mjs"), args: [], zusatz: { GITHUB_EVENT_PATH: ereignisDatei, GITHUB_STEP_SUMMARY: zusammenfassung } });
      return { ...ergebnis, zusammenfassung: readFileSync(zusammenfassung, "utf8") };
    } finally {
      git("checkout", "-q", "--detach", vorher);
    }
  }

  function pruefenLokal(basis) {
    return lauf(ordner, { programm: join(WURZEL, "tools", "pruefen.mjs"), args: ["testschutz", "--basis", basis] });
  }

  return { ordner, git, commit, wechsle, mergen, testschutz, pruefenLokal, aufraeumen: () => rmSync(ordner, { recursive: true, force: true }) };
}
