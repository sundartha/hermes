import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import { arbeitsplatz, istHermesCheckout, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import { AUFRUF_EINGABEN, EREIGNISSE, laufendeSchritte, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("ci.yml");
const TESTS = WORKFLOW.jobs.tests;
const ZWEITER_TEIL = 2;
const DAUER_DATEI = `dauer-${ZWEITER_TEIL}.json`;
const GRUENE_DATEI = 'import { test } from "node:test";\ntest("gruen", () => {});\n';
const ROTE_DATEI = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("rot", () => assert.fail("rot"));\n';
const GEMISCHTE_DATEI = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("gruen nur mit Muster", () => {});\ntest("rot ohne Muster", () => assert.fail("rot"));\n';
const DATEIEN = {
  "maschine/gruen-1.test.mjs": GRUENE_DATEI,
  "maschine/gruen-2.test.mjs": GRUENE_DATEI,
  "maschine/rot.test.mjs": ROTE_DATEI,
  "maschine/gemischt.test.mjs": GEMISCHTE_DATEI,
};
const FAILURE_SCHRITTE_HEUTE = ["Server-Log von Postgres bei Rot sichern", "Protokoll bei Rot hochladen"];

const plaetze = [];
after(() => {
  for (const platz of plaetze) platz.aufraeumen();
});

function kontext(verteilung, eingaben = {}) {
  return {
    github: EREIGNISSE.pull_request,
    inputs: { ...AUFRUF_EINGABEN, ...eingaben },
    needs: { verteilung: { result: "success", outputs: { teile: JSON.stringify(verteilung.map((leer, index) => index + 1)), anzahl: String(verteilung.length), verteilung: JSON.stringify(verteilung) } } },
    matrix: { teil: ZWEITER_TEIL },
    strategy: { "job-index": ZWEITER_TEIL - 1, "job-total": verteilung.length },
  };
}

function alsRepoMitElternteil(ordner) {
  const git = (...argumente) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...argumente], { cwd: ordner });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "Basis");
  git("add", ".");
  git("commit", "-qm", "Testdateien");
}

async function testlauf(verteilung, eingaben) {
  const platz = arbeitsplatz("ci-aufruf-tests");
  plaetze.push(platz);
  schreibeDateien(platz.arbeit, DATEIEN);
  alsRepoMitElternteil(platz.arbeit);
  const lauf = await jobAusfuehren(WORKFLOW, "tests", { kontext: kontext(verteilung, eingaben), platz });
  const dauerPfad = join(platz.arbeit, DAUER_DATEI);
  const dauern = existsSync(dauerPfad) ? JSON.parse(readFileSync(dauerPfad, "utf8")) : undefined;
  const protokoll = lauf.gelaufen.map(({ schritt, ausgabe }) => `${schritt.name}: ${ausgabe}`).join("\n");
  return { ...lauf, dauern, protokoll };
}

function testSchritt(lauf) {
  return lauf.gelaufen.find(({ schritt }) => String(schritt.run ?? "").includes("$TEST_BEFEHL"));
}

test("Im Aufruf startet tests inputs.test_befehl mit den Dateien des eigenen Teils und schreibt die Dauern nach dauer-<teil>.json", async () => {
  const lauf = await testlauf([["maschine/rot.test.mjs"], ["maschine/gruen-1.test.mjs", "maschine/gruen-2.test.mjs"]]);
  assert.ok(lauf.gelaufen.some(({ schritt }) => istHermesCheckout(schritt)), "tests checkt im Aufruf hermes ein zweites Mal aus");
  assert.ok(testSchritt(lauf), `Im Aufruf läuft ein Schritt mit $TEST_BEFEHL:\n${lauf.protokoll}`);
  assert.equal(lauf.rot, false, `Teil 2 mit zwei grünen Dateien ist grün, die rote Datei aus Teil 1 läuft nicht:\n${lauf.protokoll}`);
  assert.deepEqual(Object.keys(lauf.dauern ?? {}).sort(), ["maschine/gruen-1.test.mjs", "maschine/gruen-2.test.mjs"], `${DAUER_DATEI} nennt genau die Dateien des Teils, relativ zum Arbeitsordner`);
  for (const dauer of Object.values(lauf.dauern)) assert.ok(Number.isFinite(dauer) && dauer >= 0, `Jede Dauer ist eine Zahl ≥ 0 in Millisekunden, erhalten ${dauer}`);
});

test("Im Aufruf ist tests rot, wenn eine Testdatei des Teils rot ist", async () => {
  const lauf = await testlauf([["maschine/gruen-1.test.mjs"], ["maschine/gruen-2.test.mjs", "maschine/rot.test.mjs"]]);
  assert.ok(testSchritt(lauf), `Im Aufruf läuft ein Schritt mit $TEST_BEFEHL:\n${lauf.protokoll}`);
  assert.equal(testSchritt(lauf).status === 0, false, "Der Testschritt ist rot");
  assert.equal(lauf.rot, true, "Eine rote Testdatei macht den Job tests rot");
});

test("Im Aufruf nimmt tests den Befehl aus inputs.test_befehl", async () => {
  const lauf = await testlauf([["maschine/rot.test.mjs"], ["maschine/gemischt.test.mjs"]], { test_befehl: "node --test --test-name-pattern=gruen" });
  assert.ok(testSchritt(lauf), `Im Aufruf läuft ein Schritt mit $TEST_BEFEHL:\n${lauf.protokoll}`);
  assert.equal(lauf.rot, false, `Mit dem Befehl aus inputs.test_befehl läuft nur der grüne Test:\n${lauf.protokoll}`);
  assert.equal(umgebungVon(testSchritt(lauf).schritt, kontext([[], []], { test_befehl: "x" })).TEST_BEFEHL, "x", "TEST_BEFEHL kommt über env aus inputs.test_befehl");
});

test("Im Aufruf lädt tests die Dauern wie heute als testlauf-<teil> hoch, auch bei Rot, und hat keinen neuen Schritt mit failure()", () => {
  const imAufruf = laufendeSchritte(TESTS, kontext([[], []]));
  const testIndex = imAufruf.findIndex((schritt) => String(schritt.run ?? "").includes("$TEST_BEFEHL"));
  assert.ok(testIndex >= 0, "Im Aufruf läuft ein Schritt mit $TEST_BEFEHL");
  assert.notEqual(imAufruf[testIndex]["continue-on-error"], true, "Der Testschritt fängt Rot nicht ab");
  const hochladen = imAufruf.findIndex((schritt) => schritt.name === "Dauern hochladen");
  assert.ok(hochladen > testIndex, "Dauern hochladen läuft im Aufruf nach dem Testschritt");
  assert.equal(imAufruf[hochladen].with.name, "testlauf-${{ matrix.teil }}", "Das Artefakt heißt wie heute testlauf-<teil>");
  const mitFailure = TESTS.steps.filter((schritt) => /\bfailure\(\)/.test(String(schritt.if ?? ""))).map((schritt) => schritt.name);
  assert.deepEqual(mitFailure, FAILURE_SCHRITTE_HEUTE, "Im Job tests haben nur die beiden heutigen Schritte failure()");
});
