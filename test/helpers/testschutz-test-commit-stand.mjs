import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
export const FREMDER_AUTOR = "t <t@t>";
export const TEST_COMMIT_TITEL = "Tests für #12 Häppchen 1 (rot)";

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_") || name.startsWith("GITHUB_")) delete umgebung[name];
  return umgebung;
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

  return { ordner, git, commit, wechsle, mergen, aufraeumen: () => rmSync(ordner, { recursive: true, force: true }) };
}
