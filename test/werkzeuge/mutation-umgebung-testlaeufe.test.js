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
  'import { existsSync, writeFileSync } from "node:fs";',
  'import { spawnSync } from "node:child_process";',
  'import { test } from "node:test";',
  `const PRUEFEN = ${JSON.stringify(PRUEFEN)};`,
  'test("startet tools/pruefen.mjs", () => {',
  '  writeFileSync("innerer-plan.json", JSON.stringify({ frist: Date.now() + 600_000, tests: [], dateien: [], protokoll: "inneres-protokoll.jsonl", basisRot: "innere-basis-rot.json" }));',
  '  const kind = spawnSync("node", [PRUEFEN, "mutant"], { encoding: "utf8", env: { ...process.env, TEIL: "0", TEILE: "1", __STRYKER_ACTIVE_MUTANT__: "1", MUTATION_PLAN: "innerer-plan.json" } });',
  '  assert.ok(existsSync("inneres-protokoll.jsonl"), kind.stdout + kind.stderr);',
  "});",
  "",
].join("\n");
const ECHT_ROT = ['import assert from "node:assert/strict";', 'import { test } from "node:test";', 'test("rot", () => {', "  assert.fail();", "});", ""].join("\n");
const TESTDATEIEN = { "test/startet-pruefen.test.js": STARTET_PRUEFEN, "test/echt-rot.test.js": ECHT_ROT };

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

function aufbauen(ordner, tests) {
  const repo = join(ordner, "repo");
  mkdirSync(join(repo, "test"), { recursive: true });
  imRepo(repo, "init", "-q");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ type: "module" }));
  for (const datei of tests) writeFileSync(join(repo, datei), TESTDATEIEN[datei]);
  imRepo(repo, "add", "--", ".");
  imRepo(repo, "commit", "-q", "-m", "basis");
  return { repo, basis: imRepo(repo, "rev-parse", "HEAD") };
}

async function abdeckungLauf(ordner, tests) {
  const { repo, basis } = aufbauen(ordner, tests);
  const lauf = await testlaufMessen({ repo, basis, dateien: tests, ablage: join(ordner, "testlauf") });
  assert.ok(lauf.abdeckung !== undefined, `Mit TESTABDECKUNG_DATEI schreibt der Testlauf die Abdeckungsdatei: ${lauf.ausgabe.slice(-2000)}`);
  return lauf.abdeckung;
}

test("Eine Testdatei, die selbst tools/pruefen.mjs startet, bekommt in der Abdeckungsmessung kein null durch geerbte Werkzeug-Steuervariablen", async () => {
  await mitOrdner(async (ordner) => {
    const abdeckung = await abdeckungLauf(ordner, ["test/startet-pruefen.test.js"]);
    const gemessen = eintrag(abdeckung, "test/startet-pruefen.test.js");
    assert.ok(gemessen !== undefined && gemessen !== null, "Die grüne Testdatei steht in der Abdeckungsdatei des Testlaufs mit einer Messung");
  });
});

test("Eine wirklich rote Testdatei bekommt in der Abdeckungsmessung weiterhin null", async () => {
  await mitOrdner(async (ordner) => {
    const abdeckung = await abdeckungLauf(ordner, ["test/echt-rot.test.js"]);
    assert.equal(eintrag(abdeckung, "test/echt-rot.test.js"), null);
  });
});
