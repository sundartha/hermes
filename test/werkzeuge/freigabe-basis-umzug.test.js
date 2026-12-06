import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { befundeFuerLauf } from "../../tools/freigabe.mjs";

const DATEI = "tools/basis/selbstpruefung.json";
const PRUEFEN = fileURLToPath(new URL("../../tools/pruefen.mjs", import.meta.url));
const git = (ordner, ...argumente) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: ordner, encoding: "utf8" }).trim();

function stand(ordner, befunde) {
  mkdirSync(join(ordner, "tools/basis"), { recursive: true });
  writeFileSync(join(ordner, DATEI), JSON.stringify({ befunde }));
  git(ordner, "add", "-A");
  git(ordner, "commit", "-q", "-m", "x");
  return git(ordner, "rev-parse", "HEAD");
}

function befunde(vorher, nachher) {
  const ordner = mkdtempSync(join(tmpdir(), "umzug-"));
  git(ordner, "init", "-q");
  const basis = stand(ordner, vorher);
  const kopf = stand(ordner, nachher);
  const alt = process.cwd();
  process.chdir(ordner);
  try {
    const pull = { number: 1, head: { sha: kopf, ref: "paket/1" }, user: { login: "sundartha-agent[bot]" } };
    const reviews = [{ user: { login: "sundartha-pruefer[bot]" }, state: "APPROVED", commit_id: kopf }];
    const freigabe = befundeFuerLauf({ pull, reviews, dateien: [{ pfad: DATEI, status: "M" }], imQueue: false, basis, kopf, ziel: kopf });
    assert.deepEqual(freigabe, [], "erwartet: die Freigabe-Prüfung meldet Bestände auf paket/* nicht mehr, das prüft der Schritt bestaende");
    const bestaende = spawnSync("node", [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "true" } });
    return bestaende.status === 0 ? [] : [bestaende.stdout];
  } finally {
    process.chdir(alt);
  }
}

test("Eine Prüfregel-Bestandsdatei darf auf einem Paket-Branch nur umziehen oder schrumpfen, nie wachsen", () => {
  assert.deepEqual(befunde(["test/a.test.js|h1"], ["test/anrufe/a.test.js|h1"]), []);
  assert.deepEqual(befunde(["test/a.test.js|h1", "test/b.test.js|h2"], ["test/b.test.js|h2"]), []);
  assert.equal(befunde(["test/a.test.js|h1"], ["test/a.test.js|h1", "test/c.test.js|h3"]).length, 1);
  assert.equal(befunde(["test/a.test.js|h1"], ["test/anrufe/a.test.js|h1", "test/a.test.js|h1"]).length, 1);
});
