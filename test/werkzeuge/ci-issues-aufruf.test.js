import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { stabileWacklerSchliessen, wacklerAuswerten } from "../../tools/ci-issues.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { runnerUmgebung } from "../helpers/workflow-ausdruck.js";

const CI_ISSUES = pathToFileURL(resolve(import.meta.dirname, "../../tools/ci-issues.mjs")).href;
const ZEITGRENZE = { timeout: 120_000 };
const BAUSYSTEM = "/home/runner/work/bausystem/bausystem";
const HERMES = "/home/runner/work/hermes/hermes";
const LAUF_LINK = "https://github.com/sundartha/bausystem/actions/runs/900/attempts/2";

const AUSWERTEN = `
import { wacklerAuswerten } from ${JSON.stringify(CI_ISSUES)};
console.log(JSON.stringify(wacklerAuswerten(JSON.parse(process.env.EINGABE)).map(({ anlegen }) => anlegen.title)));
`;

function roterJob(name, log) {
  return { versuche: [{ versuch: 1, jobs: [{ id: 1, name, conclusion: "failure" }] }], logs: { 1: log }, laufLink: LAUF_LINK, offeneIssues: [], geschlosseneIssues: [] };
}

async function titelImProgramm(eingabe, umgebung) {
  const ordner = neuerTempOrdner();
  const datei = join(ordner, "auswerten.mjs");
  writeFileSync(datei, AUSWERTEN);
  const lauf = await skriptLauf("auswerten.mjs", [process.execPath, datei], { cwd: ordner, env: runnerUmgebung({ ...umgebung, EINGABE: JSON.stringify(eingabe) }) });
  assert.equal(lauf.status, 0, `Das Skript läuft durch; stderr: ${lauf.stderr}`);
  return JSON.parse(lauf.stdout);
}

function tapLog(pfad, name) {
  return [`2026-12-19T10:00:00.1234567Z # Subtest: ${pfad}`, `2026-12-19T10:00:00.1234567Z     not ok 1 - ${name}`].join("\n");
}

for (const job of ["CI", "ci / CI", "Wiederholung 3/10", "ci / Wiederholung 3/10"]) {
  test(`--wackler legt für den roten Job ${job} kein Issue an, auch wenn sein Protokoll einen roten Test nennt`, () => {
    assert.deepEqual(wacklerAuswerten(roterJob(job, tapLog(`${HERMES}/test/a.test.js`, "x"))), []);
  });
}

test("--wackler nennt einen roten Test unter GITHUB_WORKSPACE mit dem Pfad relativ zum Arbeitsordner", ZEITGRENZE, async () => {
  const tap = tapLog(`${BAUSYSTEM}/maschine/test/a.test.mjs`, "Name");
  const spec = `2026-12-19T10:00:00.1234567Z ✗ Name (${BAUSYSTEM}/maschine/test/a.test.mjs:3:1)`;
  for (const [form, log] of [["TAP-Zeile", tap], ["Spec-Zeile", spec]]) {
    assert.deepEqual(await titelImProgramm(roterJob("ci / Tests 1/8", log), { GITHUB_WORKSPACE: BAUSYSTEM }), ["Wackelig: maschine/test/a.test.mjs"], form);
  }
});

test("--wackler nennt rote Tests ohne GITHUB_WORKSPACE mit dem Pfad ab dem Testordner", ZEITGRENZE, async () => {
  const log = [tapLog(`${HERMES}/test/anmeldung/sitzung.test.js`, "Sitzung verfaellt"), `2026-12-19T10:00:00.1234567Z ✗ Web (${HERMES}/apps/web/test/seite.test.js:3:1)`].join("\n");
  const titel = await titelImProgramm(roterJob("Tests 3/12", log), {});
  assert.deepEqual(titel.toSorted(), ["Wackelig: apps/web/test/seite.test.js", "Wackelig: test/anmeldung/sitzung.test.js"]);
});

const OFFENES_ISSUE = { number: 5, title: "Wackelig: maschine/test/a.test.mjs › x", state: "open", user: { login: "github-actions[bot]" }, labels: [{ name: "wackelig" }], created_at: "2026-12-01T00:00:00Z" };

function githubMitOffenemIssue() {
  const gelesen = [];
  const antwort = async (pfad) => {
    gelesen.push(pfad);
    if (pfad.startsWith("/issues?")) return [OFFENES_ISSUE];
    if (pfad.startsWith("/actions/artifacts?")) return { total_count: 0, artifacts: [] };
    if (pfad.includes("/runs?")) return { total_count: 0, workflow_runs: [] };
    return [];
  };
  return { gelesen, lesen: antwort, alleSeiten: antwort, senden: async () => ({}) };
}

for (const [fall, umgebung, workflow] of [
  ["mit CI_DATEI aus dieser Datei", { CI_DATEI: "bausystem-ci.yml" }, "/actions/workflows/bausystem-ci.yml"],
  ["ohne CI_DATEI aus ci.yml", {}, "/actions/workflows/ci.yml"],
]) {
  test(`--stabil zählt die Läufe ${fall}`, async () => {
    const github = githubMitOffenemIssue();
    await stabileWacklerSchliessen(github, umgebung);
    const workflows = github.gelesen.filter((pfad) => pfad.includes("/runs?")).map((pfad) => pfad.split("/runs?")[0]);
    assert.deepEqual([...new Set(workflows)], [workflow]);
  });
}
