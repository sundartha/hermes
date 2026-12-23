import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { umgebungVon } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const CI = readFileSync(resolve(WURZEL, ".github/workflows/ci.yml"), "utf8");
const WORKFLOW = parse(CI);
const HERMES_EINGABEN = {};
const PR_NUMMER = 7;
const SHA = "s";
const PROZESS_FRIST_MS = 30_000;
const PR_AKTIONEN = ["opened", "synchronize", "reopened"];
const MUTATIONSJOBS = ["mutanten", "mutation"];
const PR_TEXT_LESER = [/\bPR_TEXT\b/, /pull_request\.body/, /changes\.body/, /gh pr view[^\n]*\bbody\b/];

function job(name) {
  const eintrag = WORKFLOW.jobs[name];
  assert.ok(eintrag, `Job ${name} fehlt in ci.yml`);
  return eintrag;
}

function alsJavaScript(ausdruck) {
  const ohneKlammer = String(ausdruck).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  return ohneKlammer.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
}

function ausdruckWert(ausdruck, github) {
  return new Function("github", "inputs", `return ${alsJavaScript(ausdruck)};`)(github, HERMES_EINGABEN);
}

function textMitAusdruecken(vorlage, github) {
  return String(vorlage).split(/\$\{\{|\}\}/).map((teil, index) => (index % 2 ? String(ausdruckWert(teil, github) || "") : teil)).join("");
}

function laeuft(name, github, needs) {
  const bedingung = job(name).if;
  const ergebnisse = Object.values(needs).map(({ result }) => result);
  const funktionen = {
    always: () => true,
    success: () => ergebnisse.every((ergebnis) => ergebnis === "success"),
    failure: () => ergebnisse.includes("failure"),
    cancelled: () => ergebnisse.includes("cancelled"),
  };
  const ausdruck = bedingung === undefined ? "true" : alsJavaScript(bedingung);
  const mitStatus = /\b(?:always|success|failure|cancelled)\(\)/.test(String(bedingung ?? "")) ? ausdruck : `success() && (${ausdruck})`;
  return Boolean(new Function("github", "needs", "inputs", ...Object.keys(funktionen), `return ${mitStatus};`)(github, needs, HERMES_EINGABEN, ...Object.values(funktionen)));
}

const pr = (aktion) => ({ event_name: "pull_request", sha: SHA, event: { action: aktion, pull_request: { number: PR_NUMMER, head: { sha: SHA } } } });
const ANDERE_EREIGNISSE = [
  ["merge_group", { event_name: "merge_group", sha: SHA, event: { action: "checks_requested" } }],
  ["push", { event_name: "push", sha: SHA, ref: "refs/heads/master", event: {} }],
  ["schedule", { event_name: "schedule", sha: SHA, ref: "refs/heads/master", event: { schedule: "41 3 * * *" } }],
];

function pflichtJobs(needs) {
  const schritt = job("ci").steps.find((eintrag) => eintrag.name === "Alle Pflicht-Jobs erfolgreich");
  assert.ok(schritt, "ci hat den Schritt Alle Pflicht-Jobs erfolgreich");
  const lauf = spawnSync("bash", ["-c", schritt.run], { encoding: "utf8", timeout: PROZESS_FRIST_MS, env: { ...process.env, ...umgebungVon(schritt, { inputs: HERMES_EINGABEN, needs }), NEEDS: JSON.stringify(needs) } });
  return { status: lauf.status, ausgabe: lauf.stdout + lauf.stderr };
}

test("ci-ohne-pr-text: ein PR startet die CI nur bei opened, synchronize und reopened, eine Text- oder Titeländerung startet keinen Job", () => {
  assert.deepEqual(WORKFLOW.on.pull_request.types, PR_AKTIONEN, "ci.yml startet bei pull_request nur bei opened, synchronize und reopened, nicht bei edited");
  for (const [name, eintrag] of Object.entries(WORKFLOW.jobs)) {
    assert.doesNotMatch(String(eintrag.if ?? ""), /edited/, `Job ${name} kennt keinen Textlauf mehr`);
  }
});

test("ci-ohne-pr-text: kein Schritt der CI liest den PR-Text", () => {
  for (const muster of PR_TEXT_LESER) assert.doesNotMatch(CI, muster, `ci.yml liest den PR-Text nicht (${muster})`);
  for (const [name, eintrag] of Object.entries(WORKFLOW.jobs)) {
    for (const schritt of eintrag.steps ?? []) {
      assert.equal(Object.hasOwn(schritt.env ?? {}, "TEXT_LAUF"), false, `Schritt „${schritt.name}“ im Job ${name} kennt keinen Textlauf`);
      assert.notEqual(schritt.name, "Hauptlauf des Kopf-Commits ist grün", `Job ${name} wartet nicht mehr auf einen Hauptlauf`);
    }
  }
});

test("ci-ohne-pr-text: run-name und concurrency kennen keinen Textlauf, die Gruppe eines PR-Laufs ist ci-<PR-Nummer> und ein neuer Push bricht sie ab", () => {
  assert.doesNotMatch(String(WORKFLOW["run-name"]), /CI-Text-Lauf|edited/, "run-name kennt keinen Textlauf");
  assert.doesNotMatch(String(WORKFLOW.concurrency.group), /-text|edited/, "concurrency kennt keine Gruppe für einen Textlauf");
  assert.doesNotMatch(String(WORKFLOW.concurrency["cancel-in-progress"]), /edited/, "cancel-in-progress kennt keinen Textlauf");
  for (const aktion of PR_AKTIONEN) {
    assert.equal(textMitAusdruecken(WORKFLOW.concurrency.group, pr(aktion)), `ci-${PR_NUMMER}`, `Die Gruppe bei pull_request ${aktion} ist ci-${PR_NUMMER}`);
    assert.equal(ausdruckWert(WORKFLOW.concurrency["cancel-in-progress"], pr(aktion)), true, `Ein neuer Lauf bei pull_request ${aktion} bricht den alten ab`);
  }
  assert.equal(textMitAusdruecken(WORKFLOW["run-name"], { ...pr("synchronize"), event: { ...pr("synchronize").event, pull_request: { number: PR_NUMMER, title: "Titel" } } }), "Titel", "Der PR-Lauf heißt wie der PR");
});

test("ci-ohne-pr-text: der Pflicht-Check CI wartet nicht auf Mutanten zählen und Mutation", () => {
  const needs = [job("ci").needs].flat();
  for (const name of MUTATIONSJOBS) assert.equal(needs.includes(name), false, `ci hat ${name} nicht in needs`);
  for (const name of ["pruefungen", "semgrep", "tests", "webtests", "wiederholung", "lastlauf", "widget-browser", "widget-auswahl"]) assert.ok(needs.includes(name), `ci wartet weiter auf ${name}`);
  assert.ok(!needs.includes("testschutz"), "ci wartet nicht mehr auf testschutz, den Job gibt es nicht mehr");
  assert.deepEqual(needs, ["pruefungen", "semgrep", "tests", "webtests", "wiederholung", "lastlauf", "widget-browser", "nachgestellter-anruf", "widget-auswahl"], "ci wartet genau auf diese Jobs");
  const sammelSchritt = job("ci").steps.find((schritt) => schritt.name === "Alle Pflicht-Jobs erfolgreich");
  assert.doesNotMatch(String(sammelSchritt?.run ?? ""), /testschutz/, "Der Sammel-Schritt von ci nennt testschutz nicht mehr");
});

test("ci-ohne-pr-text: ein roter oder ausgelassener Mutationsjob macht Alle Pflicht-Jobs erfolgreich nicht rot, ein roter Job pruefungen oder tests und ein ausgelassener Job tests schon", () => {
  const alle = Object.fromEntries([job("ci").needs].flat().map((name) => [name, { result: "success" }]));
  for (const name of MUTATIONSJOBS) assert.equal(Object.hasOwn(alle, name), false, `${name} kommt in Alle Pflicht-Jobs erfolgreich nicht an`);
  const ohneMutation = pflichtJobs(alle);
  assert.equal(ohneMutation.status, 0, `Ohne Ergebnis von Mutanten zählen und Mutation ist CI grün: ${ohneMutation.ausgabe}`);
  for (const [name, ergebnis] of [["pruefungen", "failure"], ["tests", "failure"], ["tests", "skipped"]]) {
    const lauf = pflichtJobs({ ...alle, [name]: { result: ergebnis } });
    assert.equal(lauf.status, 1, `${name} mit ${ergebnis} macht CI rot`);
    assert.match(lauf.ausgabe, new RegExp(`${name}: ${ergebnis}`), `CI nennt ${name}: ${ergebnis}`);
  }
});

test("ci-ohne-pr-text: Mutanten zählen und Mutation laufen weiter bei jedem PR-Lauf, nicht in der Merge-Schlange, bei push und im Tageslauf", () => {
  const gruen = { tests: { result: "success" }, mutanten: { result: "success" } };
  for (const aktion of PR_AKTIONEN) {
    assert.equal(laeuft("mutanten", pr(aktion), {}), true, `mutanten läuft bei pull_request ${aktion}`);
    assert.equal(laeuft("mutation", pr(aktion), gruen), true, `mutation läuft bei pull_request ${aktion}`);
    assert.equal(laeuft("mutation", pr(aktion), { ...gruen, tests: { result: "failure" } }), true, `mutation läuft bei pull_request ${aktion} auch nach roten Tests`);
    assert.equal(laeuft("mutation", pr(aktion), { ...gruen, mutanten: { result: "failure" } }), false, `mutation läuft bei pull_request ${aktion} nicht nach rotem mutanten`);
  }
  for (const [name, github] of ANDERE_EREIGNISSE) {
    assert.equal(laeuft("mutanten", github, {}), false, `mutanten läuft nicht bei ${name}`);
    assert.equal(laeuft("mutation", github, gruen), false, `mutation läuft nicht bei ${name}`);
  }
});
