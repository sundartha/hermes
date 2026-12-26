import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";

import { JOB_FRIST_MIN } from "../../scripts/last/bestand-stufen.mjs";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { bashSchritt, brichtAb, EREIGNISSE, GRUEN, gruppe, laeuft, laufendeSchritte, ROT, runnerUmgebung, textMitAusdruecken, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const ABLAUF = workflow("bestand.yml");
const PROGRAMM = "scripts/last/bestand-nachbau.mjs";
const AUSFUEHRBAR = 0o755;
const AUFBEWAHRUNG_TAGE = 90;
const STAGING_JOBS = ["vorbereiten", "anlegen", "abschliessen"];
const STAGING_GRUPPEN = ["staging-bestand", "staging-belegt"];
const FREMDER_ZUGANG = /\b(?:secrets|vars)\b/;
const EINMAL_JE_WOCHE = /^\d{1,2} \d{1,2} \* \* [0-7]$/;
const UEBERSPRUNGEN = { always: () => true, success: () => false, failure: () => false, cancelled: () => false };
const AUSGABEN = { vorbereiten: { teile: "[0]" } };

const vonHand = (inputs) => ({ github: { event_name: "workflow_dispatch", ref: "refs/heads/master", event: { inputs } }, inputs });
const NACHBAU = vonHand({ ort: "nachbau", bestand: "S1" });
const STAGING = vonHand({ ort: "staging", bestand: "S1" });
const WOECHENTLICH = { github: EREIGNISSE.schedule };

function laufendeJobs(lage) {
  const ergebnisse = {};
  for (const [name, job] of Object.entries(ABLAUF.jobs)) {
    const needs = Object.fromEntries([job.needs ?? []].flat().map((vorher) => [vorher, ergebnisse[vorher]]));
    const status = Object.values(needs).every(({ result }) => result === "success") ? GRUEN : UEBERSPRUNGEN;
    const startet = laeuft(job.if, { ...lage, needs }, status);
    ergebnisse[name] = { result: startet ? "success" : "skipped", outputs: startet ? (AUSGABEN[name] ?? {}) : {} };
  }
  return Object.keys(ergebnisse).filter((name) => ergebnisse[name].result === "success");
}

function nachbauJob(lage) {
  const namen = laufendeJobs(lage);
  assert.equal(namen.length, 1, `genau ein Job baut den Bestand im Nachbau, es laufen: ${namen.join(", ")}`);
  assert.ok(!STAGING_JOBS.includes(namen[0]), `${namen[0]} ist ein Job für Staging`);
  return ABLAUF.jobs[namen[0]];
}

function gruppen(lage) {
  const jobs = laufendeJobs(lage).map((name) => ABLAUF.jobs[name]);
  return [ABLAUF, ...jobs].map(({ concurrency }) => concurrency).filter(Boolean).map((eintrag) => ({ name: gruppe(eintrag, lage), brichtAb: brichtAb(eintrag, lage) }));
}

async function startAufruf(lage) {
  const job = nachbauJob(lage);
  const schritt = laufendeSchritte(job, lage).find(({ run }) => run?.includes(PROGRAMM));
  assert.ok(schritt, `der Job startet ${PROGRAMM}`);
  const ordner = neuerTempOrdner();
  const mitOrdner = { ...lage, runner: { temp: ordner } };
  const aufruf = join(ordner, "aufruf");
  writeFileSync(join(ordner, "node"), `#!/bin/sh\nprintf '%s\\0' "$@" > '${aufruf}'\n`, { mode: AUSFUEHRBAR });
  const env = { ...umgebungVon(ABLAUF, mitOrdner), ...umgebungVon(job, mitOrdner) };
  const umgebung = runnerUmgebung({ ...env, ...umgebungVon(schritt, { ...mitOrdner, env }), RUNNER_TEMP: ordner, PATH: `${ordner}${delimiter}${process.env.PATH}` });
  const lauf = await bashSchritt(schritt, { cwd: ordner, umgebung });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  const argumente = readFileSync(aufruf, "utf8").split("\0").slice(0, -1);
  const angabe = (name) => argumente[argumente.indexOf(name) + 1];
  return { job, lage: { ...mitOrdner, env }, ordner, stufe: angabe("--stufe"), ziel: resolve(ordner, angabe("--ziel")) };
}

test("Bestand: von Hand steht der Ort zur Wahl, nachbau ist vorausgewählt", () => {
  const { ort } = ABLAUF.on.workflow_dispatch.inputs;
  assert.deepEqual({ type: ort?.type, default: ort?.default, options: ort?.options }, { type: "choice", default: "nachbau", options: ["nachbau", "staging"] });
});

for (const [start, lage] of Object.entries({ "von Hand mit ort nachbau": NACHBAU, "aus dem Zeitplan": WOECHENTLICH })) {
  test(`Bestand ${start}: es läuft nur der Nachbau, ohne Geheimnis, Variable oder Umgebung, und er hält Staging nicht belegt`, () => {
    const job = nachbauJob(lage);
    assert.doesNotMatch(JSON.stringify({ env: ABLAUF.env, job }), FREMDER_ZUGANG);
    assert.equal(job.environment, undefined, "eine Umgebung brächte eigene Geheimnisse mit");
    const belegt = gruppen(lage);
    assert.deepEqual(belegt.filter(({ name }) => STAGING_GRUPPEN.includes(name)), []);
    assert.deepEqual(belegt.filter((eintrag) => eintrag.brichtAb), [], "ein zweiter Start bricht keinen laufenden Aufbau ab");
  });
}

test("Bestand von Hand mit ort staging: es laufen genau die bisherigen Jobs in der bisherigen Gruppe", () => {
  assert.deepEqual(laufendeJobs(STAGING), STAGING_JOBS);
  assert.deepEqual(gruppen(STAGING), [
    { name: "staging-bestand", brichtAb: false },
    { name: "staging-belegt", brichtAb: false },
    { name: "staging-belegt", brichtAb: false },
  ]);
});

test("Bestand: der Zeitplan startet genau einmal je Woche", () => {
  const termine = (ABLAUF.on.schedule ?? []).map(({ cron }) => cron);
  assert.equal(termine.length, 1, `genau ein Termin, war: ${JSON.stringify(termine)}`);
  assert.match(termine[0], EINMAL_JE_WOCHE);
});

const STARTS = [
  ["aus dem Zeitplan", WOECHENTLICH, "S1"],
  ["von Hand mit S1", NACHBAU, "S1"],
  ["von Hand mit loeschen", vonHand({ ort: "nachbau", bestand: "loeschen" }), "loeschen"],
];

for (const [start, lage, stufe] of STARTS) {
  test(`Bestand ${start}: im Nachbau kommt die Stufe ${stufe} an`, async () => {
    assert.equal((await startAufruf(lage)).stufe, stufe);
  });
}

for (const [start, lage] of Object.entries({ "von Hand": NACHBAU, "aus dem Zeitplan": WOECHENTLICH })) {
  test(`Bestand ${start}: nur ein grüner Nachbau hängt sein Abbild 90 Tage lang als bestand-S1 an den Lauf`, async () => {
    const aufruf = await startAufruf(lage);
    const ablage = (status) => laufendeSchritte(aufruf.job, aufruf.lage, status).filter(({ uses }) => uses?.startsWith("actions/upload-artifact@"));
    assert.deepEqual(ablage(ROT), [], "ein roter Lauf hinterlässt kein Abbild");
    const gruen = ablage(GRUEN);
    assert.equal(gruen.length, 1, "ein grüner Lauf legt genau ein Artefakt ab");
    const [{ with: angaben }] = gruen;
    const text = (wert) => textMitAusdruecken(wert, aufruf.lage).trim();
    assert.equal(text(angaben.name), "bestand-S1");
    assert.equal(Number(angaben["retention-days"]), AUFBEWAHRUNG_TAGE);
    assert.equal(angaben["if-no-files-found"], "error", "fehlt das Abbild, wird der Lauf rot statt still leer");
    assert.equal(resolve(aufruf.ordner, text(angaben.path)), aufruf.ziel, "abgelegt wird der Ordner, in den das Programm schreibt");
  });
}

test("Bestand im Nachbau: der Job hat dieselbe Frist und dasselbe k6 wie ein Teil auf Staging", () => {
  const job = nachbauJob(NACHBAU);
  const k6 = ({ steps }) => steps.find(({ uses }) => uses?.startsWith("grafana/setup-k6-action@"));
  assert.equal(job["timeout-minutes"], JOB_FRIST_MIN);
  assert.deepEqual(k6(job), k6(ABLAUF.jobs.anlegen));
});
