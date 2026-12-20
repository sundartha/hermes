import assert from "node:assert/strict";
import { test } from "node:test";

import { istHermesCheckout } from "../helpers/workflow-aufruf.js";
import { EREIGNISSE, SHA, laeuft, laufendeSchritte, textMitAusdruecken, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("wackler.yml");
const JOB = "wackler-schliessen";
const CI_DATEI_DES_AUFRUFERS = "bausystem-ci.yml";
const AUFRUF = { hermes_ref: "master", ci_datei: CI_DATEI_DES_AUFRUFERS };
const HERMES = {};
const HERMES_SCHRITTE = ["Checkout", "Node 22", "Stabile Wackel-Issues schließen"];
const VON_HAND = { event_name: "workflow_dispatch", sha: "kopf", repository: "sundartha/hermes", event: {} };
const ALLE_EREIGNISSE = { ...EREIGNISSE, workflow_dispatch: VON_HAND };
const HEUTE_LAEUFT_BEI = ["schedule", "workflow_dispatch"];
const EINGABE_IN_RUN = /\$\{\{[^}]*\binputs\./;
const WERKZEUG_DES_AUFRUFERS = /\bnode\s+"?(?:\.\/)?tools\//;

function jobLaeuft(github, inputs) {
  return laeuft(WORKFLOW.jobs[JOB].if, { github, inputs });
}

test("wackler.yml hat workflow_call mit hermes_ref (Standard master) und ci_datei (Standard ci.yml)", () => {
  const eingaben = WORKFLOW.on.workflow_call?.inputs ?? {};
  assert.equal(eingaben.hermes_ref?.type, "string", "hermes_ref ist ein string");
  assert.equal(eingaben.hermes_ref?.default, "master", "hermes_ref hat den Standard master");
  assert.equal(eingaben.ci_datei?.type, "string", "ci_datei ist ein string");
  assert.equal(eingaben.ci_datei?.default, "ci.yml", "ci_datei hat den Standard ci.yml");
});

test("wackler-schliessen läuft in hermes nur bei schedule und workflow_dispatch wie heute, im Aufruf bei jedem Ereignis des Aufrufers", () => {
  const inHermes = Object.keys(ALLE_EREIGNISSE).filter((ereignis) => jobLaeuft(ALLE_EREIGNISSE[ereignis], HERMES));
  assert.deepEqual(inHermes.toSorted(), HEUTE_LAEUFT_BEI, "in hermes läuft wackler-schliessen nur bei schedule und workflow_dispatch");
  for (const [ereignis, github] of Object.entries(ALLE_EREIGNISSE)) assert.equal(jobLaeuft(github, AUFRUF), true, `im Aufruf läuft wackler-schliessen auch bei ${ereignis}`);
});

test("wackler-schliessen hat in hermes dieselben Schritte wie heute, ohne zweiten Checkout", () => {
  for (const ereignis of HEUTE_LAEUFT_BEI) {
    const schritte = laufendeSchritte(WORKFLOW.jobs[JOB], { github: ALLE_EREIGNISSE[ereignis], inputs: HERMES });
    assert.deepEqual(schritte.map((schritt) => schritt.name), HERMES_SCHRITTE, `in hermes bei ${ereignis} laufen die heutigen Schritte`);
    assert.ok(!schritte.some(istHermesCheckout), `in hermes bei ${ereignis} kein zweiter Checkout`);
  }
});

test("wackler-schliessen im Aufruf: ci-issues.mjs --stabil aus dem zweiten Checkout mit CI_DATEI aus inputs.ci_datei", () => {
  for (const ereignis of ["schedule", "pull_request", "push"]) {
    const kontext = { github: ALLE_EREIGNISSE[ereignis], inputs: AUFRUF };
    const schritte = laufendeSchritte(WORKFLOW.jobs[JOB], kontext);
    const checkout = schritte.findIndex(istHermesCheckout);
    assert.ok(checkout >= 0, `im Aufruf bei ${ereignis} checkt wackler-schliessen sundartha/hermes ein zweites Mal aus`);
    assert.equal(schritte[checkout].with.ref, "${{ inputs.hermes_ref }}", "der zweite Checkout nimmt inputs.hermes_ref");
    assert.equal(schritte[checkout].with["persist-credentials"], false, "der zweite Checkout behält keine Zugangsdaten");
    const stabil = schritte.filter((schritt) => /ci-issues\.mjs"?\s+--stabil\b/.test(String(schritt.run ?? "")));
    assert.equal(stabil.length, 1, `im Aufruf bei ${ereignis} schließt genau ein Schritt die stabilen Wackler`);
    assert.match(stabil[0].run, /\$\{?RUNNER_TEMP\}?\/hermes\/tools\/ci-issues\.mjs/, "ci-issues.mjs kommt aus $RUNNER_TEMP/hermes");
    assert.ok(schritte.indexOf(stabil[0]) > checkout, "ci-issues.mjs läuft nach dem zweiten Checkout");
    const { env: schrittUmgebung = {} } = stabil[0];
    assert.equal(umgebungVon({ env: { CI_DATEI: schrittUmgebung.CI_DATEI } }, kontext).CI_DATEI, CI_DATEI_DES_AUFRUFERS, "CI_DATEI kommt aus inputs.ci_datei");
    assert.ok(Object.hasOwn(schrittUmgebung, "GITHUB_TOKEN"), "ci-issues.mjs bekommt GITHUB_TOKEN");
    for (const schritt of schritte) {
      assert.doesNotMatch(String(schritt.run ?? ""), WERKZEUG_DES_AUFRUFERS, `„${schritt.name}“ startet kein Werkzeug des Aufrufers`);
      assert.ok(!String(schritt.uses ?? "").startsWith("./"), `„${schritt.name}“ nutzt keine lokale Aktion des Aufrufers`);
    }
  }
  for (const schritt of WORKFLOW.jobs[JOB].steps) assert.doesNotMatch(String(schritt.run ?? ""), EINGABE_IN_RUN, `„${schritt.name}“ nimmt Eingaben nur über env`);
});

test("wackler.yml: concurrency im Aufruf mit Präfix aufruf-, in hermes zeichengleich wackler-<sha>", () => {
  const gruppe = (github, inputs) => textMitAusdruecken(WORKFLOW.concurrency.group, { github, inputs });
  for (const ereignis of HEUTE_LAEUFT_BEI) {
    assert.equal(gruppe(ALLE_EREIGNISSE[ereignis], HERMES), `wackler-${SHA}`, `in hermes bei ${ereignis}: wackler-<sha> wie heute`);
    assert.equal(gruppe(ALLE_EREIGNISSE[ereignis], AUFRUF), `aufruf-wackler-${SHA}`, `im Aufruf bei ${ereignis}: aufruf-wackler-<sha>, damit der Aufrufer mit gleicher Gruppe nicht sperrt`);
  }
  assert.equal(WORKFLOW.concurrency["cancel-in-progress"], false, "cancel-in-progress bleibt false");
});
