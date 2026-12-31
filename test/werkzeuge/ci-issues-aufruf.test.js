import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { runnerUmgebung } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const CI_ISSUES = pathToFileURL(resolve(WURZEL, "tools/ci-issues.mjs")).href;
const ZEITGRENZE = { timeout: 120_000 };
const BAUSYSTEM = "/home/runner/work/bausystem/bausystem";
const HERMES = "/home/runner/work/hermes/hermes";
const LAUF_LINK = "https://github.com/sundartha/bausystem/actions/runs/900/attempts/2";

const ordner = mkdtempSync(join(tmpdir(), "ci-issues-aufruf-"));
after(() => rmSync(ordner, { recursive: true, force: true }));

const AUSWERTEN = `
import { wacklerAuswerten } from ${JSON.stringify(CI_ISSUES)};
const eingabe = JSON.parse(process.env.EINGABE);
const aktionen = wacklerAuswerten({ ...eingabe, offeneIssues: [], geschlosseneIssues: [] });
console.log(JSON.stringify(aktionen.map((aktion) => aktion.anlegen?.title ?? aktion.kommentieren?.body ?? aktion)));
`;

const STABIL = `
import { stabileWacklerSchliessen } from ${JSON.stringify(CI_ISSUES)};
const gelesen = [];
const issue = { number: 5, title: "Wackelig: maschine/test/a.test.mjs › x", state: "open", user: { login: "github-actions[bot]" }, labels: [{ name: "wackelig" }], created_at: "2026-12-01T00:00:00Z" };
const antwort = (pfad) => {
  gelesen.push(pfad);
  if (pfad.startsWith("/issues?")) return [issue];
  if (pfad.includes("/runs?")) return { workflow_runs: [] };
  if (pfad.startsWith("/actions/artifacts?")) return { total_count: 0, artifacts: [] };
  return [];
};
await stabileWacklerSchliessen({ lesen: async (pfad) => antwort(pfad), alleSeiten: async (pfad) => antwort(pfad), senden: async () => ({}) });
console.log(JSON.stringify(gelesen));
`;

function skript(name, inhalt) {
  const pfad = join(ordner, name);
  writeFileSync(pfad, inhalt);
  return pfad;
}

function sauberesUmfeld(zusatz) {
  return runnerUmgebung(zusatz);
}

async function starte(datei, umgebung) {
  const lauf = await skriptLauf(basename(datei), [process.execPath, datei], { cwd: ordner, env: sauberesUmfeld(umgebung) });
  assert.equal(lauf.status, 0, `Das Skript läuft durch; stderr: ${lauf.stderr}`);
  const zeilen = lauf.stdout.trim().split("\n");
  return JSON.parse(zeilen.at(-1));
}

function titel({ jobs, log, arbeitsordner }) {
  const versuche = [{ versuch: 1, jobs: jobs.map((name, index) => ({ id: index + 1, name, conclusion: "failure" })) }];
  const logs = Object.fromEntries(jobs.map((name, index) => [index + 1, log]));
  const umgebung = { EINGABE: JSON.stringify({ versuche, logs, laufLink: LAUF_LINK }), ...(arbeitsordner === undefined ? {} : { GITHUB_WORKSPACE: arbeitsordner }) };
  return starte(skript("auswerten.mjs", AUSWERTEN), umgebung);
}

function tapLog(pfad, name) {
  return [`2026-12-19T10:00:00.1234567Z # Subtest: ${pfad}`, `2026-12-19T10:00:00.1234567Z     not ok 1 - ${name}`].join("\n");
}

test("--wackler wertet einen Job <Aufrufer> / CI nicht aus, wie den Job CI", ZEITGRENZE, async () => {
  const log = tapLog(`${HERMES}/test/a.test.js`, "x");
  assert.deepEqual(await titel({ jobs: ["CI"], log }), [], "Der Job CI wird heute nicht ausgewertet");
  assert.deepEqual(await titel({ jobs: ["ci / CI"], log }), [], "Der Job ci / CI wird wie CI nicht ausgewertet");
});

test("--wackler behandelt <Aufrufer> / Wiederholung 3/10 wie Wiederholung 3/10", ZEITGRENZE, async () => {
  const log = tapLog(`${HERMES}/test/a.test.js`, "x");
  assert.deepEqual(await titel({ jobs: ["ci / Wiederholung 3/10"], log }), await titel({ jobs: ["Wiederholung 3/10"], log }), "Mit Präfix des Aufrufers dasselbe Ergebnis wie ohne");
});

test("--wackler nennt einen roten Test unter GITHUB_WORKSPACE mit dem Pfad relativ zum Arbeitsordner", ZEITGRENZE, async () => {
  const tap = tapLog(`${BAUSYSTEM}/maschine/test/a.test.mjs`, "Name");
  assert.deepEqual(await titel({ jobs: ["ci / Tests 1/8"], log: tap, arbeitsordner: BAUSYSTEM }), ["Wackelig: maschine/test/a.test.mjs"], "TAP-Zeile: Pfad relativ zu GITHUB_WORKSPACE");
  const spec = `2026-12-19T10:00:00.1234567Z ✗ Name (${BAUSYSTEM}/maschine/test/a.test.mjs:3:1)`;
  assert.deepEqual(await titel({ jobs: ["ci / Tests 1/8"], log: spec, arbeitsordner: BAUSYSTEM }), ["Wackelig: maschine/test/a.test.mjs"], "Spec-Zeile: Pfad relativ zu GITHUB_WORKSPACE");
});

test("--wackler nennt für hermes-Jobnamen und -Pfade dieselben Titel wie heute, mit und ohne GITHUB_WORKSPACE", ZEITGRENZE, async () => {
  const log = [tapLog(`${HERMES}/test/anmeldung/sitzung.test.js`, "Sitzung verfaellt"), `2026-12-19T10:00:00.1234567Z ✗ Web (${HERMES}/apps/web/test/seite.test.js:3:1)`].join("\n");
  const erwartet = ["Wackelig: test/anmeldung/sitzung.test.js", "Wackelig: apps/web/test/seite.test.js"];
  assert.deepEqual((await titel({ jobs: ["Tests 3/12", "CI"], log })).sort(), erwartet.sort(), "Ohne GITHUB_WORKSPACE wie heute");
  assert.deepEqual((await titel({ jobs: ["Tests 3/12", "CI"], log, arbeitsordner: HERMES })).sort(), erwartet.sort(), "Mit GITHUB_WORKSPACE von hermes wie heute");
});

test("--stabil liest die Läufe aus der Datei in CI_DATEI, ohne CI_DATEI aus ci.yml", ZEITGRENZE, async () => {
  const gelesenMit = (await starte(skript("stabil.mjs", STABIL), { CI_DATEI: "bausystem-ci.yml" })).filter((pfad) => pfad.includes("/runs?"));
  assert.ok(gelesenMit.length > 0, "--stabil liest Läufe");
  for (const pfad of gelesenMit) assert.ok(pfad.startsWith("/actions/workflows/bausystem-ci.yml/runs?"), `Mit CI_DATEI liest --stabil die Läufe von bausystem-ci.yml, gelesen ${pfad}`);
  const gelesenOhne = (await starte(skript("stabil.mjs", STABIL), {})).filter((pfad) => pfad.includes("/runs?"));
  for (const pfad of gelesenOhne) assert.ok(pfad.startsWith("/actions/workflows/ci.yml/runs?"), `Ohne CI_DATEI liest --stabil die Läufe von ci.yml, gelesen ${pfad}`);
});
