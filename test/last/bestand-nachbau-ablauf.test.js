import assert from "node:assert/strict";
import { test } from "node:test";

import { JOB_FRIST_MIN, teileVon } from "../../scripts/last/bestand-stufen.mjs";
import { brichtAb, EREIGNISSE, GRUEN, gruppe, laeuft, workflow } from "../helpers/workflow-ausdruck.js";
import { spieleAblaufNach } from "./bestand-ablauf-nachspielen.js";

const ABLAUF = workflow("bestand.yml");
const AUFBEWAHRUNG_TAGE = 90;
const ZWISCHENSTAND_HOECHSTENS_TAGE = 7;
const GESCHEITERTER_TEIL = 3;
const STAGING_JOBS = ["vorbereiten", "anlegen", "abschliessen"];
const STAGING_GRUPPEN = ["staging-bestand", "staging-belegt"];
const FREMDER_ZUGANG = /\b(?:secrets|vars)\b/;
const EINMAL_JE_WOCHE = /^\d{1,2} \d{1,2} \* \* [0-7]$/;
const UEBERSPRUNGEN = { always: () => true, success: () => false, failure: () => false, cancelled: () => false };
const AUSGABEN = { vorbereiten: { teile: "[0]" } };

const vonHand = (inputs) => ({ github: { event_name: "workflow_dispatch", ref: "refs/heads/master", event: { inputs } }, inputs });
const nachbau = (bestand) => vonHand({ ort: "nachbau", bestand });
const STAGING = vonHand({ ort: "staging", bestand: "S1" });
const WOECHENTLICH = { github: EREIGNISSE.schedule };
const STARTS = { "von Hand mit S1": nachbau("S1"), "aus dem Zeitplan": WOECHENTLICH, "von Hand mit S2": nachbau("S2") };

const nummern = (stufe) => teileVon(stufe).map(({ teil }) => teil);
const mitNamen = (artefakte, name) => artefakte.filter((eintrag) => eintrag.name === name);

function laufendeStagingJobs() {
  const ergebnisse = {};
  for (const [name, job] of Object.entries(ABLAUF.jobs)) {
    const needs = Object.fromEntries([job.needs ?? []].flat().map((vorher) => [vorher, ergebnisse[vorher]]));
    const status = Object.values(needs).every(({ result }) => result === "success") ? GRUEN : UEBERSPRUNGEN;
    const startet = laeuft(job.if, { ...STAGING, needs }, status);
    ergebnisse[name] = { result: startet ? "success" : "skipped", outputs: startet ? (AUSGABEN[name] ?? {}) : {} };
  }
  return Object.keys(ergebnisse).filter((name) => ergebnisse[name].result === "success");
}

function gruppen(namen, lage) {
  const jobs = namen.map((name) => ABLAUF.jobs[name]);
  const eintraege = [ABLAUF, ...jobs].flatMap(({ concurrency }) => concurrency ?? []);
  return eintraege.map((eintrag) => ({ name: gruppe(eintrag, lage), brichtAb: brichtAb(eintrag, lage) }));
}

test("Bestand: von Hand steht der Ort zur Wahl, nachbau ist vorausgewählt", () => {
  const { workflow_dispatch: vonHandGestartet } = ABLAUF.on;
  const { ort } = vonHandGestartet.inputs;
  assert.deepEqual({ type: ort?.type, default: ort?.default, options: ort?.options }, { type: "choice", default: "nachbau", options: ["nachbau", "staging"] });
});

for (const [start, lage] of Object.entries(STARTS)) {
  test(`Bestand ${start}: es läuft nur der Nachbau, ohne Geheimnis, Variable oder Umgebung, und er hält Staging nicht belegt`, async () => {
    const { gelaufen } = await spieleAblaufNach(ABLAUF, lage);
    assert.ok(gelaufen.length > 0, "der Ablauf tut etwas");
    assert.deepEqual(gelaufen.filter((name) => STAGING_JOBS.includes(name)), [], "kein Job für Staging läuft");
    const jobs = gelaufen.map((name) => ABLAUF.jobs[name]);
    assert.doesNotMatch(JSON.stringify({ env: ABLAUF.env, jobs }), FREMDER_ZUGANG);
    for (const job of jobs) assert.equal(job.environment, undefined, "eine Umgebung brächte eigene Geheimnisse mit");
    const belegt = gruppen(gelaufen, lage);
    assert.deepEqual(belegt.filter(({ name }) => STAGING_GRUPPEN.includes(name)), []);
    assert.deepEqual(belegt.filter((eintrag) => eintrag.brichtAb), [], "ein zweiter Start bricht keinen laufenden Aufbau ab");
  });
}

test("Bestand von Hand mit ort staging: es laufen genau die bisherigen Jobs in der bisherigen Gruppe", () => {
  const namen = laufendeStagingJobs();
  assert.deepEqual(namen, STAGING_JOBS);
  assert.deepEqual(gruppen(namen, STAGING), [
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

for (const [start, lage] of Object.entries({ "von Hand": nachbau("S1"), "aus dem Zeitplan": WOECHENTLICH })) {
  test(`Bestand ${start}: S1 entsteht in einem einzigen Teil und hängt 90 Tage lang als bestand-S1 am Lauf`, async () => {
    const lauf = await spieleAblaufNach(ABLAUF, lage);
    assert.equal(lauf.gruen, true, lauf.ausgabe);
    assert.deepEqual(lauf.gebaut, [{ stufe: "S1", teil: 0 }]);
    assert.deepEqual(lauf.artefakte, [{ name: "bestand-S1", tage: AUFBEWAHRUNG_TAGE, beschreibung: { stufe: "S1", kunden: 1000, anrufe: 50_000 }, teile: [0] }]);
  });
}

for (const [stufe, summe] of Object.entries({ S2: { kunden: 10_000, anrufe: 500_000 }, S3: { kunden: 100_000, anrufe: 500_000 } })) {
  test(`Bestand von Hand mit ${stufe}: jeder Teil baut auf dem vorigen auf, und nur der ganze Bestand heißt bestand-${stufe}`, async () => {
    const lauf = await spieleAblaufNach(ABLAUF, nachbau(stufe));
    assert.equal(lauf.gruen, true, lauf.ausgabe);
    assert.deepEqual(lauf.gebaut, nummern(stufe).map((teil) => ({ stufe, teil })));
    assert.deepEqual(mitNamen(lauf.artefakte, `bestand-${stufe}`), [{ name: `bestand-${stufe}`, tage: AUFBEWAHRUNG_TAGE, beschreibung: { stufe, ...summe }, teile: nummern(stufe) }]);
    for (const { name, tage } of lauf.artefakte.filter((eintrag) => eintrag.name !== `bestand-${stufe}`)) {
      assert.match(name, new RegExp(`^bestand-${stufe}-teil-\\d+$`), "ein Zwischenstand ist am Namen zu erkennen");
      assert.ok(tage >= 1 && tage <= ZWISCHENSTAND_HOECHSTENS_TAGE, `${name} bleibt nur wenige Tage, nicht ${tage}`);
    }
  });
}

for (const [stufe, scheitert] of [["S1", 0], ["S2", GESCHEITERTER_TEIL], ["S2", nummern("S2").at(-1)]]) {
  test(`Bestand von Hand mit ${stufe}: scheitert Teil ${scheitert}, startet kein weiterer, und es gibt kein bestand-${stufe}`, async () => {
    const lauf = await spieleAblaufNach(ABLAUF, nachbau(stufe), { scheitert });
    assert.equal(lauf.gruen, false, "der Lauf ist rot");
    assert.deepEqual(lauf.gebaut.map(({ teil }) => teil), nummern(stufe).slice(0, scheitert + 1));
    assert.deepEqual(mitNamen(lauf.artefakte, `bestand-${stufe}`), []);
  });
}

test("Bestand von Hand mit loeschen: im Nachbau endet der Ablauf rot und ohne Abbild", async () => {
  const lauf = await spieleAblaufNach(ABLAUF, nachbau("loeschen"));
  assert.equal(lauf.gruen, false, lauf.ausgabe);
  assert.deepEqual(lauf.artefakte, []);
});

test("Bestand im Nachbau: der bauende Job hat dieselbe Frist und dasselbe k6 wie ein Teil auf Staging", async () => {
  const { bauende } = await spieleAblaufNach(ABLAUF, nachbau("S1"));
  assert.equal(bauende.length, 1, `genau ein Job baut den Bestand, es sind: ${bauende.join(", ")}`);
  const job = ABLAUF.jobs[bauende[0]];
  const k6 = ({ steps }) => steps.find(({ uses }) => uses?.startsWith("grafana/setup-k6-action@"));
  assert.equal(job["timeout-minutes"], JOB_FRIST_MIN);
  assert.deepEqual(k6(job), k6(ABLAUF.jobs.anlegen));
});
