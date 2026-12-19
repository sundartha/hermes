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
const JOB = "nachgestellter-anruf";
const JOB_NAME = "Nachgestellter Anruf";
const NODE_NPM_CI = "./.github/actions/node-npm-ci";
const POSTGRES = "./.github/actions/postgres";
const AUSWAHL_AUFRUF = /node tools\/nachgestellter-anruf\.mjs --basis HEAD\^1/;
const SHA_PIN = /@[0-9a-f]{40}(?:\s|$)/;
const SHA = "s";
const PR_NUMMER = 7;
const PROZESS_FRIST_MS = 30_000;
const NICHT_ABGEDECKT = "Nicht abgedeckt: Medienweg, Ton und Verhalten des Sprachagenten (siehe #7221).";
const ABGEDECKTE_BEREICHE = ["Zustand über zwei Instanzen", "Signaturprüfung", "MCP-Werkzeuge", "Ergebnis im Widget"];
const ROTPROBEN = [
  ["getrennt", "Zustand über zwei Instanzen"],
  ["signatur-aus", "Signaturprüfung"],
  ["widget-aus", "Anrufstart bis Ergebnis im Widget"],
];

const EREIGNISSE = [
  ["pull_request opened", { event_name: "pull_request", sha: SHA, ref: `refs/pull/${PR_NUMMER}/merge`, event: { action: "opened", pull_request: { number: PR_NUMMER } } }],
  ["pull_request synchronize", { event_name: "pull_request", sha: SHA, ref: `refs/pull/${PR_NUMMER}/merge`, event: { action: "synchronize", pull_request: { number: PR_NUMMER } } }],
  ["push", { event_name: "push", sha: SHA, ref: "refs/heads/master", event: {} }],
  ["schedule", { event_name: "schedule", sha: SHA, ref: "refs/heads/master", event: { schedule: "41 3 * * *" } }],
];
const MERGE_GROUP = { event_name: "merge_group", sha: SHA, ref: "refs/heads/gh-readonly-queue/master/pr-7", event: { action: "checks_requested" } };

function job(name) {
  const eintrag = WORKFLOW.jobs[name];
  assert.ok(eintrag, `Job ${name} fehlt in ci.yml`);
  return eintrag;
}

function jobText(name) {
  const treffer = CI.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z0-9-]+:\\n|(?![\\s\\S]))`, "m"));
  assert.ok(treffer, `Job ${name} fehlt in ci.yml`);
  return treffer[1];
}

function alsJavaScript(ausdruck) {
  const ohneKlammer = String(ausdruck).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  return ohneKlammer.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
}

function auswerten(ausdruck, github) {
  const funktionen = { always: () => true, success: () => true, failure: () => false, cancelled: () => false, contains: (liste, wert) => String(liste ?? "").includes(wert), startsWith: (text, anfang) => String(text ?? "").startsWith(anfang) };
  return new Function("github", "inputs", ...Object.keys(funktionen), `return ${alsJavaScript(ausdruck)};`)(github, HERMES_EINGABEN, ...Object.values(funktionen));
}

function laeuft(github) {
  const bedingung = job(JOB).if;
  return bedingung === undefined ? true : Boolean(auswerten(bedingung, github));
}

const schritte = () => job(JOB).steps ?? [];
const schrittIndex = (passt) => schritte().findIndex(passt);

function auswahlSchritt() {
  const index = schrittIndex((schritt) => AUSWAHL_AUFRUF.test(schritt.run ?? ""));
  assert.ok(index >= 0, `Der Job ${JOB} fragt node tools/nachgestellter-anruf.mjs --basis HEAD^1, ob die Änderung den Anrufbereich betrifft`);
  const schritt = schritte()[index];
  assert.ok(schritt.id, "Der Auswahlschritt hat eine id, damit spätere Schritte sein Ergebnis betroffen lesen");
  return { index, schritt };
}

function nurWennBetroffen(schritt, auswahlId) {
  const bedingung = String(schritt.if ?? "").replace(/\s/g, "");
  return bedingung.includes(`steps.${auswahlId}.outputs.betroffen=='true'`);
}

const szenarioIndex = () => schrittIndex((schritt) => /\bnpm test\b/.test(schritt.run ?? "") && !/NACHGESTELLTER_ANRUF_ROTPROBE/.test(schritt.run ?? ""));
const rotprobenIndex = () => schrittIndex((schritt) => /NACHGESTELLTER_ANRUF_ROTPROBE/.test(`${schritt.run ?? ""}${JSON.stringify(schritt.env ?? {})}`));

function pflichtJobs(needs) {
  const schritt = job("ci").steps.find((eintrag) => eintrag.name === "Alle Pflicht-Jobs erfolgreich");
  assert.ok(schritt, "ci hat den Schritt Alle Pflicht-Jobs erfolgreich");
  const lauf = spawnSync("bash", ["-c", schritt.run], { encoding: "utf8", timeout: PROZESS_FRIST_MS, env: { ...process.env, ...umgebungVon(schritt, { inputs: HERMES_EINGABEN, needs }), NEEDS: JSON.stringify(needs) } });
  return { status: lauf.status, ausgabe: lauf.stdout + lauf.stderr };
}

test("Der Job nachgestellter-anruf heißt Nachgestellter Anruf und startet nur in der Merge-Warteschlange, nicht bei pull_request, push oder schedule", () => {
  assert.equal(job(JOB).name, JOB_NAME, `Der Job ${JOB} heißt ${JOB_NAME}`);
  assert.equal(laeuft(MERGE_GROUP), true, "Der nachgestellte Anruf läuft bei merge_group");
  for (const [name, github] of EREIGNISSE) assert.equal(laeuft(github), false, `Der nachgestellte Anruf startet nicht bei ${name}`);
});

test("CI wartet auf den nachgestellten Anruf: grün nur bei success, skipped ist erlaubt wie bei lastlauf, failure und cancelled machen CI rot", () => {
  const needs = [job("ci").needs].flat();
  assert.ok(needs.includes(JOB), `${JOB} steht in needs von ci`);
  const alle = Object.fromEntries(needs.map((name) => [name, { result: "success" }]));
  assert.equal(pflichtJobs(alle).status, 0, "Mit grünem nachgestelltem Anruf ist CI grün");
  const ausgelassen = pflichtJobs({ ...alle, [JOB]: { result: "skipped" } });
  assert.equal(ausgelassen.status, 0, `Ein ausgelassener nachgestellter Anruf (am PR) lässt CI grün: ${ausgelassen.ausgabe}`);
  for (const ergebnis of ["failure", "cancelled"]) {
    const lauf = pflichtJobs({ ...alle, [JOB]: { result: ergebnis } });
    assert.equal(lauf.status, 1, `Ein nachgestellter Anruf mit ${ergebnis} macht CI rot`);
    assert.match(lauf.ausgabe, new RegExp(`${JOB}: ${ergebnis}`), `CI nennt ${JOB}: ${ergebnis}`);
  }
});

test("Node 22 und npm ci läuft im Job immer und vor dem Auswahlschritt, der gegen HEAD^1 vergleicht und betroffen ausgibt", () => {
  const checkout = schritte().find((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.ok(checkout, "Der Job checkt das Repo aus");
  const tiefe = checkout.with?.["fetch-depth"];
  assert.ok(tiefe === 0 || tiefe >= 2, `fetch-depth reicht bis HEAD^1, gefunden: ${tiefe}`);
  const einrichtung = schrittIndex((schritt) => schritt.uses === NODE_NPM_CI);
  assert.ok(einrichtung >= 0, `Der Job ruft ${NODE_NPM_CI} auf`);
  const node = schritte()[einrichtung];
  assert.equal(node.name, "Node 22 und npm ci", "Der Schritt heißt Node 22 und npm ci");
  assert.equal(node.with?.web, "false", "Node 22 und npm ci ohne die Website (web: \"false\")");
  assert.equal(node.if, undefined, "Node 22 und npm ci läuft ohne Bedingung, damit depcruise für die Auswahl da ist");
  const { index, schritt } = auswahlSchritt();
  assert.ok(einrichtung < index, "Node 22 und npm ci steht vor dem Auswahlschritt");
  assert.equal(schritt.if, undefined, "Der Auswahlschritt läuft immer");
  assert.match(schritt.run, /betroffen=/, "Der Auswahlschritt gibt betroffen aus");
  assert.match(schritt.run, /GITHUB_OUTPUT/, "betroffen landet in GITHUB_OUTPUT");
});

test("Postgres, Szenario und Rotproben hängen an betroffen == 'true' und laufen in dieser Reihenfolge nach der Auswahl", () => {
  const { index: auswahl, schritt } = auswahlSchritt();
  const postgres = schrittIndex((eintrag) => eintrag.uses === POSTGRES);
  const szenario = szenarioIndex();
  const rotproben = rotprobenIndex();
  assert.ok(postgres > auswahl, "Postgres startet erst nach der Auswahl");
  assert.ok(szenario > postgres, "Das Szenario läuft nach dem Start von Postgres");
  assert.ok(rotproben > szenario, "Die Rotproben laufen nach dem grünen Szenario-Lauf");
  for (const [name, index] of [["Postgres", postgres], ["Szenario", szenario], ["Rotproben", rotproben]]) {
    assert.ok(nurWennBetroffen(schritte()[index], schritt.id), `${name} läuft nur, wenn steps.${schritt.id}.outputs.betroffen == 'true'`);
  }
  assert.match(schritte()[szenario].run, /\bnpm test --/, "Das Szenario läuft über npm test mit den Dateien aus der Auswahl");
});

test("Die Rotproben laufen je Art getrennt, nennen den erwarteten roten Test und machen den Job mit Rotprobe <art> rot", () => {
  const lauf = schritte()[rotprobenIndex()];
  const text = `${lauf.run ?? ""}${JSON.stringify(lauf.env ?? {})}`;
  for (const [art, testname] of ROTPROBEN) {
    assert.ok(text.includes(art), `Die Rotproben kennen die Art ${art}`);
    assert.ok(text.includes(testname), `Die Rotprobe ${art} erwartet den Test „${testname}“ als roten Test`);
  }
  assert.match(text, /Rotprobe /, "Eine misslungene Rotprobe meldet die Zeile Rotprobe <art>: …");
  assert.match(text, /exit 1/, "Eine misslungene Rotprobe macht den Job rot");
});

test("Der Job schreibt in die Zusammenfassung, was abgedeckt ist, was nicht und bei betroffen=false nicht betroffen", () => {
  const text = jobText(JOB);
  assert.ok(text.includes(NICHT_ABGEDECKT), `Der Job nennt den Satz „${NICHT_ABGEDECKT}“`);
  for (const bereich of ABGEDECKTE_BEREICHE) assert.ok(text.includes(bereich), `Der Job nennt den abgedeckten Bereich ${bereich}`);
  assert.ok(text.includes("nicht betroffen"), "Der Job nennt bei betroffen=false „nicht betroffen“");
  const zusammenfassung = schritte().find((schritt) => /GITHUB_STEP_SUMMARY/.test(schritt.run ?? ""));
  assert.ok(zusammenfassung, "Ein Schritt schreibt nach $GITHUB_STEP_SUMMARY");
  assert.match(String(zusammenfassung.if ?? ""), /always\(\)/, "Die Zusammenfassung entsteht auch bei Rot (if: always())");
});

test("Der Job nutzt keine Geheimnisse, keine Variablen, keine gespeicherten Zugangsdaten, nur contents: read und nur per SHA gepinnte Actions", () => {
  const text = jobText(JOB);
  assert.doesNotMatch(text, /secrets\./, "keine Geheimnisse");
  assert.doesNotMatch(text, /vars\./, "keine Variablen");
  assert.deepEqual(job(JOB).permissions, { contents: "read" }, "nur contents: read");
  const checkout = schritte().find((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.equal(checkout?.with?.["persist-credentials"], false, "persist-credentials: false");
  for (const [, ziel] of text.matchAll(/uses:\s*(\S+)/g)) {
    assert.ok(ziel.startsWith("./") || SHA_PIN.test(`${ziel} `), `Action ohne SHA-Pin: ${ziel}`);
  }
});
