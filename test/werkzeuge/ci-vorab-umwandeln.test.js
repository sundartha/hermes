import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { spionQuelle, vonNodeUmgewandelt } from "../helpers/vorab-probe.mjs";
import { arbeitsplatz, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import { AUFRUF_EINGABEN, EREIGNISSE, laufendeSchritte, runnerUmgebung, workflow } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = workflow("ci.yml");
const TESTDATEI = "test/wert.test.js";

function kontextVon({ ereignis, inputs = {}, workspace = "/arbeit" }) {
  return {
    github: { ...EREIGNISSE[ereignis], workspace },
    inputs,
    needs: { verteilung: { result: "success", outputs: { teile: "[1]", anzahl: "1", verteilung: JSON.stringify([[TESTDATEI]]) } } },
    matrix: { teil: 1 },
    strategy: { "job-index": 0, "job-total": 1 },
  };
}

function repoAnlegen(ordner, dateien) {
  const git = (...argumente) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...argumente], { cwd: ordner, env: runnerUmgebung() });
  schreibeDateien(ordner, dateien);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "Basis");
  git("add", ".");
  git("commit", "-qm", "Änderung");
}

async function testsJob(t, { dateien, mitWerkzeugen = false, ...fall }) {
  const platz = arbeitsplatz("ci-vorab");
  t.after(platz.aufraeumen);
  const protokoll = join(platz.ordner, "von-node-umgewandelt.txt");
  if (mitWerkzeugen) cpSync(join(WURZEL, "tools"), join(platz.arbeit, "tools"), { recursive: true });
  repoAnlegen(platz.arbeit, { ...dateien, "spion.mjs": spionQuelle(protokoll, platz.arbeit) });
  const lauf = await jobAusfuehren(WORKFLOW, "tests", { kontext: kontextVon({ ...fall, workspace: platz.arbeit }), platz });
  const ausgabe = lauf.gelaufen.map(({ schritt, ausgabe: text }) => `${schritt.name}: ${text}`).join("\n");
  assert.equal(lauf.rot, false, `Der Job tests ist rot:\n${ausgabe}`);
  return { ausgabe, arbeit: platz.arbeit, vonNode: vonNodeUmgewandelt(protokoll) };
}

for (const ereignis of ["pull_request", "merge_group"]) {
  test(`Der CI-Job tests startet Hermes-Tests bei ${ereignis} mit vorab umgewandeltem TypeScript`, async (t) => {
    const dateien = {
      "package.json": JSON.stringify({ type: "module", scripts: { test: 'NODE_OPTIONS="--import=./spion.mjs $NODE_OPTIONS" node start.mjs' } }),
      "src/wert.ts": "export const wert: number = 41;\n",
      "start.mjs": 'import { wert } from "./src/wert.ts";\nconsole.log(`Wert ist ${wert}`);\n',
    };
    const { ausgabe, vonNode } = await testsJob(t, { ereignis, dateien, mitWerkzeugen: true });
    assert.match(ausgabe, /Wert ist 41/);
    assert.deepEqual(vonNode, [], "Diese Dateien wandelt Node im Schritt „Tests“ noch selbst um");
  });
}

test("Der CI-Job tests wandelt TypeScript erst um, wenn Node und die Pakete eingerichtet sind", () => {
  const schritte = laufendeSchritte(WORKFLOW.jobs.tests, kontextVon({ ereignis: "pull_request" }));
  const einrichten = schritte.findIndex(({ uses }) => uses === "./.github/actions/node-npm-ci");
  const umwandeln = schritte.findIndex(({ run }) => String(run).includes("tools/vorab-bauen.mjs"));
  assert.ok(einrichten >= 0, "Der Job richtet Node und die Pakete ein");
  assert.ok(umwandeln > einrichten, `Umwandeln ist Schritt ${umwandeln}, Einrichten Schritt ${einrichten} (-1 heißt: fehlt)`);
});

test("Im Aufruf aus einem anderen Repo laufen dessen Tests ohne Vorab-Schritt und ohne Vorladen", async (t) => {
  const dateien = {
    "package.json": JSON.stringify({ type: "module" }),
    "src/wert.ts": "export const wert: number = 41;\n",
    "start.mjs": 'console.log(`NODE_OPTIONS: ${process.env.NODE_OPTIONS ?? "nicht gesetzt"}`);\n',
  };
  const { ausgabe, arbeit } = await testsJob(t, { ereignis: "pull_request", inputs: { ...AUFRUF_EINGABEN, test_befehl: "node start.mjs" }, dateien });
  assert.match(ausgabe, /NODE_OPTIONS: nicht gesetzt/);
  assert.equal(existsSync(join(arbeit, ".vorab")), false, "Im fremden Repo entsteht kein Ordner .vorab");
});
