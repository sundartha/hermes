import assert from "node:assert/strict";
import { test } from "node:test";

import { AUFRUF_EINGABEN, EREIGNISSE, GRUEN, PR, ROT, SHA, laeuft, textMitAusdruecken, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("ci.yml");
const HERMES = {};
const AUFRUF_EREIGNISSE = ["pull_request", "merge_group"];
const IM_AUFRUF = ["pruefungen", "verteilung", "tests", "ci"];
const IM_AUFRUF_MIT_SEMGREP = ["pruefungen", "semgrep", "verteilung", "tests", "ci"];
const STANDARD_TESTBEFEHL = "node --test --test-concurrency=4";

const HEUTE = {
  pruefungen: { name: "Prüfungen", needs: undefined, frist: 15, ereignisse: ["pull_request", "merge_group"] },
  semgrep: { name: "Semgrep", needs: undefined, frist: 10, ereignisse: ["pull_request", "merge_group"] },
  verteilung: { name: "Verteilung", needs: undefined, frist: 5, ereignisse: ["pull_request", "merge_group"] },
  tests: { name: "Tests ${{ matrix.teil }}/${{ needs.verteilung.outputs.anzahl }}", needs: "verteilung", frist: 20, ereignisse: ["pull_request", "merge_group"] },
  webtests: { name: "Web-Tests", needs: undefined, frist: 10, ereignisse: ["pull_request", "merge_group"] },
  wiederholung: { name: "Wiederholung ${{ matrix.lauf }}/${{ strategy.job-total }}", needs: "widget-auswahl", frist: 60, ereignisse: ["pull_request"] },
  mutanten: { name: "Mutanten zählen", needs: undefined, frist: 15, ereignisse: ["pull_request"] },
  mutation: { name: "Mutation ${{ matrix.teil }}/${{ strategy.job-total }}", needs: ["tests", "mutanten", "widget-auswahl"], frist: 60, ereignisse: ["pull_request"] },
  "mutation-nach-merge": { name: "Mutation nach dem Merge", needs: ["mutanten", "mutation"], frist: 5, ereignisse: ["pull_request", "push"] },
  lastlauf: { name: "Lastlauf", needs: undefined, frist: 30, ereignisse: ["merge_group"] },
  "widget-browser": { name: "Widget-Browsertests ${{ matrix.teil }}/${{ needs.widget-auswahl.outputs.anzahl }}", needs: "widget-auswahl", frist: 20, ereignisse: ["pull_request", "merge_group", "schedule"] },
  "widget-auswahl": { name: "Widget-Auswahl", needs: undefined, frist: 15, ereignisse: ["pull_request", "merge_group", "schedule"] },
  "nachgestellter-anruf": { name: "Nachgestellter Anruf", needs: undefined, frist: 20, ereignisse: ["merge_group"] },
  ci: { name: "CI", needs: ["pruefungen", "semgrep", "tests", "webtests", "wiederholung", "lastlauf", "widget-browser", "nachgestellter-anruf", "widget-auswahl"], frist: 45, ereignisse: ["pull_request", "merge_group"] },
  ueberholt: { name: "Überholte Läufe abbrechen", needs: undefined, frist: 5, ereignisse: ["merge_group"] },
  zwischenspeicher: { name: "Zwischenspeicher für Chromium und ffmpeg", needs: undefined, frist: 10, ereignisse: ["push"] },
};

const HERMES_SCHRITTE = {
  pruefungen: [
    "Checkout",
    "Basis ist der Elternteil des Merge-Commits",
    "Node 22 und npm ci",
    "Secret-Scan (gitleaks)",
    "Lint (ESLint mit den Hermes-Regeln)",
    "Eingefrorene Bestände wachsen nicht",
    "Typprüfung",
    "Architektur (dependency-cruiser)",
    "Pflicht-Einstellungen (Liste, Code, .env.example)",
    "Alarmregeln und Anleitungen",
    "npm audit",
    "Lieferkette (Mindestalter neuer Paketversionen)",
    "Migrationen (Squawk)",
    "Umbenennung .js→.ts (nur Typen ergänzt)",
  ],
  semgrep: ["Checkout", "Basis ist der Elternteil des Merge-Commits", "Node 22", "Semgrep installieren", "Semgrep auf den geänderten Dateien"],
  verteilung: ["Checkout", "Node 22 und npm ci", "Dauern aus dem letzten erfolgreichen Lauf der Merge-Schlange holen", "Testdateien nach Dauer auf Teile verteilen"],
  tests: ["Checkout", "Postgres starten", "Node 22 und npm ci", "Code unter src/ geändert?", "Tests", "Server-Log von Postgres bei Rot sichern", "Protokoll bei Rot hochladen", "Dauern hochladen", "Dauern hochladen, zweiter Versuch"],
  ci: ["Alle Pflicht-Jobs erfolgreich", "Checkout", "Node 22", "Wackler erfassen"],
};

function needsAlle(job, ergebnis) {
  return Object.fromEntries([job.needs ?? []].flat().map((name) => [name, { result: ergebnis, outputs: { teile: "[1]", anzahl: "1", verteilung: "[[]]" } }]));
}

function jobLaeuft(name, { github, inputs, status = GRUEN }) {
  const job = WORKFLOW.jobs[name];
  return laeuft(job.if, { github, inputs, needs: needsAlle(job, status === GRUEN ? "success" : "failure") }, status);
}

const SCHRITT_AUSGABEN = [{}, { src: { outputs: { geaendert: "ja" } }, hochladen: { outcome: "failure" } }];
const HERMES_LAEUFE = Object.values(EREIGNISSE).flatMap((github) => ["1", "2"].flatMap((versuch) => SCHRITT_AUSGABEN.map((steps) => ({ github: { ...github, run_attempt: versuch }, inputs: HERMES, steps }))));

function nurImAufruf(schritt) {
  return HERMES_LAEUFE.every((kontext) => !laeuft(schritt.if, kontext, GRUEN) && !laeuft(schritt.if, kontext, ROT));
}

test("ci.yml hat zusätzlich den Auslöser workflow_call mit den Eingaben des Aufrufs, alle heutigen Auslöser bleiben gleich", () => {
  assert.deepEqual(WORKFLOW.on.push, { branches: ["master"] }, "push auf master bleibt");
  assert.deepEqual(WORKFLOW.on.pull_request, { branches: ["master"], types: ["opened", "synchronize", "reopened"] }, "pull_request bleibt");
  assert.deepEqual(WORKFLOW.on.merge_group, { types: ["checks_requested"] }, "merge_group bleibt");
  assert.deepEqual(WORKFLOW.on.schedule, [{ cron: "41 3 * * *" }], "schedule bleibt");
  assert.deepEqual(Object.keys(WORKFLOW.on).sort(), ["merge_group", "pull_request", "push", "schedule", "workflow_call"], "ci.yml hat genau die heutigen Auslöser und zusätzlich workflow_call");
});

const EINGABEN = [
  ["hermes_ref", "string", "master"],
  ["testdateien", "string", undefined],
  ["test_befehl", "string", STANDARD_TESTBEFEHL],
  ["teile", "number", 0],
  ["ci_datei", "string", "ci.yml"],
  ["lint_befehl", "string", ""],
  ["typ_befehl", "string", ""],
  ["mit_gitleaks", "boolean", false],
  ["mit_semgrep", "boolean", false],
  ["mit_npm", "boolean", false],
];

function eingabe(name) {
  const aufruf = WORKFLOW.on.workflow_call ?? {};
  const eingaben = aufruf.inputs ?? {};
  return eingaben[name] ?? {};
}

test("Die Eingaben von workflow_call in ci.yml haben Typ und Standard des Aufrufs", () => {
  for (const [name, typ, standard] of EINGABEN) {
    const { type, default: vorgabe } = eingabe(name);
    assert.equal(type, typ, `Eingabe ${name} hat den Typ ${typ}`);
    if (standard !== undefined) assert.equal(vorgabe ?? { number: 0, string: "", boolean: false }[typ], standard, `Eingabe ${name} hat den Standard ${JSON.stringify(standard)}`);
  }
});

test("Im Kontext hermes laufen alle Jobs von ci.yml bei jedem Ereignis wie heute, mit gleichem Namen, needs und Frist", () => {
  assert.deepEqual(Object.keys(WORKFLOW.jobs).sort(), Object.keys(HEUTE).sort(), "ci.yml hat dieselben Jobs wie heute");
  for (const [name, heute] of Object.entries(HEUTE)) {
    const job = WORKFLOW.jobs[name];
    assert.equal(job.name, heute.name, `Job ${name} heißt weiter ${heute.name}`);
    assert.deepEqual(job.needs, heute.needs, `Job ${name} hat dieselben needs`);
    assert.equal(job["timeout-minutes"], heute.frist, `Job ${name} hat die Frist ${heute.frist} Minuten`);
    const laufendBei = Object.keys(EREIGNISSE).filter((ereignis) => jobLaeuft(name, { github: EREIGNISSE[ereignis], inputs: HERMES }));
    assert.deepEqual(laufendBei, heute.ereignisse, `Job ${name} läuft bei denselben Ereignissen wie heute`);
  }
  for (const name of ["ci", "mutation-nach-merge"]) {
    const laufendNachRot = Object.keys(EREIGNISSE).filter((ereignis) => jobLaeuft(name, { github: EREIGNISSE[ereignis], inputs: HERMES, status: ROT }));
    assert.deepEqual(laufendNachRot, HEUTE[name].ereignisse, `Job ${name} läuft auch nach roten Jobs wie heute`);
  }
});

test("Im Kontext hermes haben pruefungen, semgrep, verteilung, tests und ci dieselben Schritte wie heute, kein Aufruf-Schritt läuft dort", () => {
  for (const [name, heute] of Object.entries(HERMES_SCHRITTE)) {
    const { steps } = WORKFLOW.jobs[name];
    const hermesSchritte = steps.filter((schritt) => !nurImAufruf(schritt)).map((schritt) => schritt.name);
    assert.deepEqual(hermesSchritte, heute, `Job ${name} hat für hermes genau die heutigen Schritte`);
  }
});

test("Im Aufruf laufen bei pull_request und merge_group genau pruefungen, verteilung, tests und ci, semgrep nur mit mit_semgrep, die übrigen hermes-Jobs nie", () => {
  const faelle = [
    [AUFRUF_EINGABEN, IM_AUFRUF],
    [{ ...AUFRUF_EINGABEN, mit_semgrep: false }, IM_AUFRUF],
    [{ ...AUFRUF_EINGABEN, mit_semgrep: true }, IM_AUFRUF_MIT_SEMGREP],
    [{ ...AUFRUF_EINGABEN, mit_semgrep: true, mit_gitleaks: true, mit_npm: true, lint_befehl: "npm run lint", typ_befehl: "npx tsc" }, IM_AUFRUF_MIT_SEMGREP],
  ];
  for (const ereignis of AUFRUF_EREIGNISSE) {
    for (const [inputs, erwartetGruen] of faelle) {
      for (const status of [GRUEN, ROT]) {
        const laufende = Object.keys(WORKFLOW.jobs).filter((name) => jobLaeuft(name, { github: EREIGNISSE[ereignis], inputs, status }));
        const erwartet = status === GRUEN ? erwartetGruen : ["ci"];
        assert.deepEqual(laufende, erwartet, `Im Aufruf bei ${ereignis} mit ${JSON.stringify(inputs)} (${status === GRUEN ? "alle needs grün" : "needs rot, nur Jobs mit always()"}) laufen genau ${erwartet.join(", ")}`);
      }
    }
  }
  for (const ereignis of AUFRUF_EREIGNISSE) {
    assert.equal(jobLaeuft("pruefungen", { github: EREIGNISSE[ereignis], inputs: AUFRUF_EINGABEN }), true, `pruefungen läuft im Aufruf bei ${ereignis} immer`);
    assert.equal(jobLaeuft("semgrep", { github: EREIGNISSE[ereignis], inputs: AUFRUF_EINGABEN }), false, `semgrep läuft im Aufruf bei ${ereignis} ohne mit_semgrep nicht`);
    assert.equal(jobLaeuft("semgrep", { github: EREIGNISSE[ereignis], inputs: { ...AUFRUF_EINGABEN, mit_semgrep: true } }), true, `semgrep läuft im Aufruf bei ${ereignis} mit mit_semgrep`);
  }
});

test("concurrency: im Aufruf eine eigene Gruppe mit Präfix aufruf-, im Kontext hermes zeichengleich wie heute", () => {
  const gruppe = (github, inputs) => textMitAusdruecken(WORKFLOW.concurrency.group, { github, inputs });
  assert.equal(gruppe(EREIGNISSE.pull_request, HERMES), `ci-${PR}`, "PR-Lauf in hermes: ci-<PR-Nummer>");
  assert.equal(gruppe(EREIGNISSE.merge_group, HERMES), `ci-${SHA}`, "Merge-Schlange in hermes: ci-<sha>");
  assert.equal(gruppe(EREIGNISSE.push, HERMES), `ci-${SHA}`, "push in hermes: ci-<sha>");
  assert.equal(gruppe(EREIGNISSE.schedule, HERMES), `ci-${SHA}-taeglich`, "Tageslauf in hermes: ci-<sha>-taeglich");
  assert.equal(gruppe(EREIGNISSE.pull_request, AUFRUF_EINGABEN), `aufruf-ci-${PR}`, "PR-Lauf im Aufruf: aufruf-ci-<PR-Nummer>, damit der Aufrufer mit gleicher Gruppe nicht sperrt");
  assert.equal(gruppe(EREIGNISSE.merge_group, AUFRUF_EINGABEN), `aufruf-ci-${SHA}`, "Merge-Schlange im Aufruf: aufruf-ci-<sha>");
});
