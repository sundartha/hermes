import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { eintrag, saubereUmgebung, testlaufMessen } from "../helpers/abdeckung-im-plan.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");

const STARTET_PRUEFEN = [
  'import assert from "node:assert/strict";',
  'import { spawnSync } from "node:child_process";',
  'import { test } from "node:test";',
  `const PRUEFEN = ${JSON.stringify(PRUEFEN)};`,
  'test("startet tools/pruefen.mjs", () => {',
  '  const kind = spawnSync("node", [PRUEFEN, "mutation", "--basis", "HEAD"], { encoding: "utf8" });',
  '  assert.match(kind.stdout, /### Mutation 1\\/1 auf den geänderten Zeilen/, kind.stdout + kind.stderr);',
  "});",
  "",
].join("\n");
const TESTDATEI = "test/startet-pruefen.test.js";

async function mitOrdner(ablauf) {
  const ordner = realpathSync(mkdtempSync(join(tmpdir(), "mutation-umgebung-")));
  try {
    return await ablauf(ordner);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

function imRepo(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: saubereUmgebung(), encoding: "utf8" }).trim();
}

function aufbauen(ordner) {
  const repo = join(ordner, "repo");
  mkdirSync(join(repo, "test"), { recursive: true });
  imRepo(repo, "init", "-q");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(repo, TESTDATEI), STARTET_PRUEFEN);
  imRepo(repo, "add", "--", ".");
  imRepo(repo, "commit", "-q", "-m", "basis");
  return { repo, basis: imRepo(repo, "rev-parse", "HEAD") };
}

async function abdeckungLauf(ordner) {
  const { repo, basis } = aufbauen(ordner);
  const lauf = await testlaufMessen({ repo, basis, dateien: [TESTDATEI], ablage: join(ordner, "testlauf") });
  assert.ok(lauf.abdeckung !== undefined, `Mit TESTABDECKUNG_DATEI schreibt der Testlauf die Abdeckungsdatei: ${lauf.ausgabe.slice(-2000)}`);
  return lauf.abdeckung;
}

test("Eine Testdatei, die selbst tools/pruefen.mjs startet, bekommt in der Abdeckungsmessung kein null durch geerbte Werkzeug-Steuervariablen", async () => {
  await mitOrdner(async (ordner) => {
    const abdeckung = await abdeckungLauf(ordner);
    const gemessen = eintrag(abdeckung, TESTDATEI);
    assert.ok(gemessen !== undefined && gemessen !== null, "Die grüne Testdatei steht in der Abdeckungsdatei des Testlaufs mit einer Messung");
  });
});
