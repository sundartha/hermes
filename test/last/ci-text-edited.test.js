import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const CI = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const PRUEFUNGEN = ["pruefungen", "semgrep", "tests", "webtests", "codeql", "lastlauf"];
const TEXTLESER = ["testschutz", "mutanten", "mutation"];
const NUR_PR = ["wiederholung", ...TEXTLESER];

const WORKFLOW = parse(CI);

function jobText(name) {
  assert.ok(WORKFLOW.jobs[name], `Job ${name} fehlt in ci.yml`);
  return WORKFLOW.jobs[name].if;
}

const STATUSFUNKTION = /\b(?:always|success|failure|cancelled)\(\)/;

function vorgaenger(job, ereignis) {
  const { needs } = WORKFLOW.jobs[job];
  const namen = [needs ?? []].flat();
  return Object.fromEntries(namen.map((name) => [name, { result: laeuft(name, ereignis) ? "success" : "skipped" }]));
}

function laeuft(job, ereignis) {
  const bedingung = jobText(job);
  const needs = vorgaenger(job, ereignis);
  const ergebnisse = Object.values(needs).map(({ result }) => result);
  const statusfunktionen = {
    always: () => true,
    success: () => ergebnisse.every((ergebnis) => ergebnis === "success"),
    failure: () => ergebnisse.includes("failure"),
    cancelled: () => false,
  };
  const ausdruck = bedingung === undefined ? "true" : bedingung;
  const mitStatus = STATUSFUNKTION.test(String(bedingung ?? "")) ? ausdruck : `success() && (${ausdruck})`;
  const github = { event_name: ereignis.name, event: { action: ereignis.aktion, changes: ereignis.aenderungen } };
  return Boolean(new Function("github", "needs", ...Object.keys(statusfunktionen), `return ${mitStatus};`)(github, needs, ...Object.values(statusfunktionen)));
}

test("ci-text-edited: Textänderung am PR startet genau Testschutz, Mutanten zählen und Mutation, die schweren Prüfungen und die Wiederholung nicht", () => {
  const edited = (job) => laeuft(job, { name: "pull_request", aktion: "edited", aenderungen: { body: { from: "alt" } } });
  for (const job of TEXTLESER) assert.equal(edited(job), true, `${job} startet bei geändertem PR-Text`);
  for (const job of [...PRUEFUNGEN, "wiederholung"]) assert.equal(edited(job), false, `${job} startet bei geändertem PR-Text nicht`);
  assert.equal(edited("ci"), true);
});

test("ci-text-edited: Titeländerung ohne Textänderung startet keine Arbeit", () => {
  for (const job of [...NUR_PR, ...PRUEFUNGEN]) {
    assert.equal(laeuft(job, { name: "pull_request", aktion: "edited", aenderungen: { title: { from: "alt" } } }), false, `${job} startet bei einer Titeländerung nicht`);
  }
});

test("ci-text-edited: opened, synchronize, reopened und Merge-Queue starten wie zuvor", () => {
  for (const aktion of ["opened", "synchronize", "reopened"]) {
    for (const job of [...NUR_PR, "pruefungen", "semgrep", "tests", "webtests", "codeql"]) {
      assert.equal(laeuft(job, { name: "pull_request", aktion }), true, `${job} ${aktion}`);
    }
    assert.equal(laeuft("lastlauf", { name: "pull_request", aktion }), false, aktion);
  }
  for (const job of ["pruefungen", "semgrep", "tests", "webtests", "lastlauf"]) {
    assert.equal(laeuft(job, { name: "merge_group", aktion: "checks_requested" }), true, job);
  }
  for (const job of NUR_PR) assert.equal(laeuft(job, { name: "merge_group", aktion: "checks_requested" }), false, `${job} läuft nicht in der Merge-Schlange`);
  for (const job of NUR_PR) {
    assert.equal(laeuft(job, { name: "push", aktion: undefined }), false, `${job} läuft nicht beim Push auf master`);
    assert.equal(laeuft(job, { name: "schedule", aktion: undefined }), false, `${job} läuft nicht im Tageslauf`);
  }
  assert.equal(laeuft("codeql", { name: "merge_group", aktion: "checks_requested" }), false);
});

test("ci-text-edited: Textlauf liegt in eigener Gruppe und verdrängt den Hauptlauf nie, ein neuer Push bricht Hauptläufe ab", () => {
  const regel = String(WORKFLOW.concurrency["cancel-in-progress"]);
  const bricht = (aktion) => Boolean(new Function("github", `return ${regel.replace(/^\$\{\{|\}\}$/g, "")};`)({ event_name: "pull_request", event: { action: aktion } }));
  assert.equal(bricht("edited"), false);
  assert.equal(bricht("synchronize"), true);
  const github = (aktion) => ({ sha: "s", event_name: "pull_request", event: { action: aktion, pull_request: { number: 7 } } });
  const teile = WORKFLOW.concurrency.group.split(/\$\{\{|\}\}/);
  const ausdruck = teile.map((t, i) => (i % 2 ? `(${t})` : JSON.stringify(t))).filter((t) => t !== '""').join(" + ");
  const gruppenName = (aktion) => new Function("github", `return ${ausdruck};`)(github(aktion));
  assert.notEqual(gruppenName("edited"), gruppenName("synchronize"));
  assert.equal(gruppenName("synchronize"), gruppenName("opened"));
  assert.equal(gruppenName("synchronize"), gruppenName("reopened"));
});

function schrittRun(name) {
  const start = CI.indexOf(`- name: ${name}\n`);
  assert.ok(start >= 0, `Schritt ${name} fehlt`);
  const schritt = CI.slice(start).split("\n\n")[0];
  const zeilen = schritt.split("\n");
  const i = zeilen.findIndex((z) => z.trim() === "run: |");
  return zeilen.slice(i + 1).map((z) => z.slice(10)).join("\n");
}

function fuehreAus(name, env, gh) {
  const ordner = mkdtempSync(join(tmpdir(), "text-edited-"));
  writeFileSync(join(ordner, "gh"), `#!/bin/sh\n${gh ?? "exit 1"}\n`);
  chmodSync(join(ordner, "gh"), 0o755);
  try {
    return spawnSync("bash", ["-c", schrittRun(name)], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${ordner}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", KOPF: "abc", WARTE_SEKUNDEN: "0", TAKT_SEKUNDEN: "0", ...env },
    });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

function ghMitLaeufen(laeufe) {
  const json = JSON.stringify({ workflow_runs: laeufe });
  return `while [ $# -gt 0 ]; do [ "$1" = "--jq" ] && jq -r "$2" <<'J'\n${json}\nJ\nshift; done`;
}

const lauf = (titel, zeit, [status, ergebnis]) => ({ display_title: titel, status, conclusion: ergebnis, created_at: zeit });

test("ci-text-edited: Sammel-Job im Textlauf lässt übersprungene schwere Jobs zu, sonst nicht", () => {
  const needs = JSON.stringify({ pruefungen: { result: "skipped" }, tests: { result: "skipped" }, wiederholung: { result: "skipped" }, testschutz: { result: "success" } });
  assert.equal(fuehreAus("Alle Pflicht-Jobs erfolgreich", { NEEDS: needs, TEXT_LAUF: "true" }).status, 0);
  const r = fuehreAus("Alle Pflicht-Jobs erfolgreich", { NEEDS: needs, TEXT_LAUF: "false" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /pruefungen: skipped/);
  for (const job of ["wiederholung", "testschutz"]) {
    for (const textLauf of ["true", "false"]) {
      const rot = JSON.stringify({ [job]: { result: "failure" } });
      assert.equal(fuehreAus("Alle Pflicht-Jobs erfolgreich", { NEEDS: rot, TEXT_LAUF: textLauf }).status, 1, `Ein roter Job ${job} macht CI rot`);
    }
  }
});

test("ci-text-edited: Außerhalb des Textlaufs dürfen genau Wiederholung, Testschutz, Mutanten zählen, Mutation und Lastlauf übersprungen sein", () => {
  const darfFehlen = ["wiederholung", "testschutz", "mutanten", "mutation", "lastlauf"];
  const uebersprungen = (jobs) => JSON.stringify(Object.fromEntries(jobs.map((job) => [job, { result: "skipped" }])));
  assert.equal(fuehreAus("Alle Pflicht-Jobs erfolgreich", { NEEDS: uebersprungen(darfFehlen), TEXT_LAUF: "false" }).status, 0, "In der Merge-Schlange sind Wiederholung und Testschutz übersprungen, CI ist trotzdem grün");
  for (const job of ["pruefungen", "semgrep", "tests", "webtests", "widget-browser", "rotprobe"]) {
    assert.equal(fuehreAus("Alle Pflicht-Jobs erfolgreich", { NEEDS: uebersprungen([job]), TEXT_LAUF: "false" }).status, 1, `Ein übersprungener Job ${job} ist außerhalb des Textlaufs rot`);
  }
});

test("ci-text-edited: Textlauf wartet auf den letzten Hauptlauf des Kopf-Commits und ist nur grün, wenn der grün abgeschlossen ist", () => {
  const schritt = "Hauptlauf des Kopf-Commits ist grün";
  const gruen = lauf("Titel", "2026-11-22T10:00:00Z", ["completed", "success"]);
  assert.equal(fuehreAus(schritt, {}, ghMitLaeufen([gruen])).status, 0);
  const rot = fuehreAus(schritt, {}, ghMitLaeufen([lauf("Titel", "2026-11-22T10:00:00Z", ["completed", "failure"])]));
  assert.equal(rot.status, 1);
  assert.match(rot.stdout, /Hauptlauf/);
  const laeuft = ghMitLaeufen([lauf("Titel", "2026-11-22T10:00:00Z", ["in_progress", null])]);
  assert.equal(fuehreAus(schritt, {}, laeuft).status, 1);
  const spaeter = (ergebnis) => `n=$(cat "$(dirname "$0")/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$(dirname "$0")/n"\nif [ "$n" -lt 2 ]; then\n${laeuft}\nelse\n${ghMitLaeufen([lauf("Titel", "2026-11-22T10:00:00Z", ["completed", ergebnis])])}\nfi`;
  assert.equal(fuehreAus(schritt, { WARTE_SEKUNDEN: "60" }, spaeter("success")).status, 0);
  assert.equal(fuehreAus(schritt, { WARTE_SEKUNDEN: "60" }, spaeter("failure")).status, 1);
  assert.equal(fuehreAus(schritt, {}, ghMitLaeufen([])).status, 1);
  assert.equal(fuehreAus(schritt, {}, ghMitLaeufen([lauf("CI-Text-Lauf", "2026-11-22T11:00:00Z", ["completed", "success"])])).status, 1);
  const neuerRot = [gruen, lauf("Titel", "2026-11-22T11:00:00Z", ["completed", "failure"])];
  assert.equal(fuehreAus(schritt, {}, ghMitLaeufen(neuerRot)).status, 1);
  assert.equal(fuehreAus(schritt, {}, ghMitLaeufen([...neuerRot].reverse())).status, 1);
  assert.equal(fuehreAus(schritt, {}, "exit 1").status, 1);
});

test("ci-text-edited: Der Hauptlauf-Schritt läuft nur im Textlauf", () => {
  assert.match(CI, /- name: Hauptlauf des Kopf-Commits ist grün\n {8}if: \$\{\{ github\.event\.action == 'edited' \}\}\n/);
  assert.match(CI, /^on:\n(?:.*\n)*? {4}types: \[opened, synchronize, reopened, edited\]$/m);
});
