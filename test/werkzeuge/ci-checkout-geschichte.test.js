import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { arbeitsplatz, jobAusfuehren } from "../helpers/workflow-aufruf.js";
import { AUFRUF_EINGABEN, EREIGNISSE, PR, runnerUmgebung, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("ci.yml");
const CHECKOUT = /^actions\/checkout@/;
const TIEFE_OHNE_ANGABE = 1;
const PR_REF = `refs/remotes/pull/${PR}/merge`;
const SCHLANGE = "gh-readonly-queue";

const FAELLE = [
  { titel: "tests am PR", job: "tests", ereignis: "pull_request", startetTests: /npm test/ },
  { titel: "tests in der Merge-Schlange", job: "tests", ereignis: "merge_group", startetTests: /npm test/ },
  { titel: "tests im Aufruf aus einem Repo mit Hauptzweig main", job: "tests", ereignis: "pull_request", startetTests: /\$TEST_BEFEHL/, stamm: "main", inputs: AUFRUF_EINGABEN },
  { titel: "wiederholung am PR", job: "wiederholung", ereignis: "pull_request", startetTests: /pruefen\.mjs wiederholung/ },
  { titel: "mutation am PR", job: "mutation", ereignis: "pull_request", startetTests: /pruefen\.mjs mutation/ },
];
const FAELLE_AM_PR = FAELLE.filter(({ ereignis }) => ereignis === "pull_request");
const IN_DER_SCHLANGE = FAELLE.find(({ ereignis }) => ereignis === "merge_group");

function git(ordner, ...argumente) {
  return execFileSync("git", argumente, { cwd: ordner, encoding: "utf8", env: runnerUmgebung(), stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function zeilen(ordner, ...argumente) {
  return git(ordner, ...argumente).split("\n").filter(Boolean);
}

function commit(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
  git(ordner, "add", ".");
  git(ordner, "commit", "-qm", `${pfad}: ${inhalt}`);
  return git(ordner, "rev-parse", "HEAD");
}

function baueQuelle(ordner, stamm) {
  mkdirSync(ordner);
  git(ordner, "init", "-q", "-b", stamm);
  git(ordner, "config", "user.email", "t@example.invalid");
  git(ordner, "config", "user.name", "t");
  git(ordner, "config", "uploadpack.allowAnySHA1InWant", "true");
  commit(ordner, "alt.txt", "erster Commit");
  git(ordner, "checkout", "-qb", "fremd/zweig");
  commit(ordner, "fremd.txt", "gehört zu keinem Lauf");
  git(ordner, "checkout", "-q", stamm);
  const abzweig = commit(ordner, "alt.txt", "zweiter Commit");

  git(ordner, "checkout", "-qb", "pr");
  commit(ordner, "src/neu.js", "eins");
  commit(ordner, "test/neu.test.js", "eins");
  commit(ordner, "src/neu.js", "zwei");
  git(ordner, "checkout", "-q", stamm);
  commit(ordner, "weiter.txt", "nach dem Abzweig");
  git(ordner, "checkout", "-q", "--detach");
  git(ordner, "merge", "-q", "--no-ff", "-m", "Merge-Commit des PR", "pr");
  const pullRequest = git(ordner, "rev-parse", "HEAD");
  git(ordner, "checkout", "-q", stamm);
  commit(ordner, "weiter.txt", "nach dem Merge-Commit");

  git(ordner, "checkout", "-qb", `${SCHLANGE}/${stamm}/davor`);
  const davor = commit(ordner, "davor.txt", "Eintrag davor");
  git(ordner, "checkout", "-qb", `${SCHLANGE}/${stamm}/eigener`);
  const eintrag = commit(ordner, "src/neu.js", "zwei");
  return { ordner, stamm, abzweig, davor, commits: { pull_request: pullRequest, merge_group: eintrag } };
}

function auschecken(arbeit, quelle, { job, ereignis }) {
  const { steps } = WORKFLOW.jobs[job];
  const schritt = steps.find(({ uses, with: eingaben }) => CHECKOUT.test(String(uses)) && !eingaben?.repository);
  const tiefe = Number(schritt.with?.["fetch-depth"] ?? TIEFE_OHNE_ANGABE);
  const eigenerZweig = `${SCHLANGE}/${quelle.stamm}/eigener`;
  const ziel = ereignis === "pull_request" ? PR_REF : `refs/remotes/origin/${eigenerZweig}`;
  const eigener = `+${quelle.commits[ereignis]}:${ziel}`;
  const alles = ["origin", "+refs/heads/*:refs/remotes/origin/*", "+refs/tags/*:refs/tags/*", ...(ereignis === "pull_request" ? [eigener] : [])];
  const abruf = tiefe <= 0 ? alles : [`--depth=${tiefe}`, "origin", eigener];
  git(arbeit, "init", "-q");
  git(arbeit, "remote", "add", "origin", pathToFileURL(quelle.ordner).href);
  git(arbeit, "fetch", "-q", "--no-tags", ...abruf);
  git(arbeit, "checkout", "-q", "--detach", ziel);
  return ziel;
}

function kontextVon({ ereignis, inputs = {} }, quelle) {
  const vorlage = EREIGNISSE[ereignis];
  const event = {
    ...vorlage.event,
    repository: { ...vorlage.event.repository, default_branch: quelle.stamm },
    ...(ereignis === "pull_request" ? { pull_request: { ...vorlage.event.pull_request, base: { sha: quelle.abzweig } } } : { merge_group: { ...vorlage.event.merge_group, base_sha: quelle.davor } }),
  };
  return {
    github: { ...vorlage, sha: quelle.commits[ereignis], event },
    inputs,
    needs: { "widget-auswahl": { result: "success", outputs: { betroffen: "false" } } },
  };
}

function bisZumTeststart({ job, startetTests }) {
  const { steps } = WORKFLOW.jobs[job];
  const start = steps.findIndex(({ run }) => startetTests.test(String(run ?? "")));
  assert.ok(start >= 0, `Der Job ${job} hat keinen Schritt, der Tests startet (${startetTests})`);
  return { ...WORKFLOW, jobs: { [job]: { steps: steps.slice(0, start) } } };
}

async function vorDemTeststart(t, fall) {
  const platz = arbeitsplatz("ci-checkout-geschichte");
  t.after(platz.aufraeumen);
  const quelle = baueQuelle(join(platz.ordner, "quelle"), fall.stamm ?? "master");
  const eigenerRef = auschecken(platz.arbeit, quelle, fall);
  const lauf = await jobAusfuehren(bisZumTeststart(fall), fall.job, { kontext: kontextVon(fall, quelle), platz });
  assert.equal(lauf.rot, false, `Ein Schritt vor dem Teststart ist rot:\n${lauf.gelaufen.map(({ schritt, ausgabe }) => `${schritt.name}: ${ausgabe}`).join("\n")}`);
  return { quelle, arbeit: platz.arbeit, eigenerRef, commit: quelle.commits[fall.ereignis] };
}

for (const fall of FAELLE) {
  test(`CI-Checkout, ${fall.titel}: kein fremder Zweig wird geholt, die Geschichte des geprüften Commits ist vollständig`, async (t) => {
    const { quelle, arbeit, eigenerRef, commit: geprueft } = await vorDemTeststart(t, fall);
    const erlaubt = new Set([eigenerRef, `refs/remotes/origin/${quelle.stamm}`]);
    const fremde = zeilen(arbeit, "for-each-ref", "--format=%(refname)").filter((ref) => !erlaubt.has(ref));
    assert.deepEqual(fremde, [], "Der Job holt Zweige, die er nicht prüft. Das Holen aller Zweige hing in der Merge-Schlange bis zu 13 Minuten");
    assert.deepEqual(zeilen(arbeit, "rev-list", "HEAD"), zeilen(quelle.ordner, "rev-list", geprueft), "Im Job fehlen frühere Commits, die Tests lesen");
  });

  test(`CI-Checkout, ${fall.titel}: beim Teststart ist origin/${fall.stamm ?? "master"} der Stand, auf dem der geprüfte Commit aufsetzt`, async (t) => {
    const { quelle, arbeit, commit: geprueft } = await vorDemTeststart(t, fall);
    const hauptzweig = zeilen(arbeit, "for-each-ref", "--format=%(objectname)", `refs/remotes/origin/${quelle.stamm}`);
    assert.deepEqual(hauptzweig, [git(quelle.ordner, "rev-parse", `${geprueft}^1`)]);
  });
}

for (const fall of FAELLE_AM_PR) {
  test(`CI-Checkout, ${fall.titel}: geänderte Dateien, merge-base und PR-Commits sind dieselben wie im vollständigen Klon`, async (t) => {
    const { quelle, arbeit, commit: geprueft } = await vorDemTeststart(t, fall);
    assert.deepEqual(zeilen(arbeit, "diff", "--name-status", "HEAD^1"), ["A\tsrc/neu.js", "A\ttest/neu.test.js"]);
    assert.equal(git(arbeit, "merge-base", "HEAD", `origin/${quelle.stamm}`), git(quelle.ordner, "merge-base", geprueft, quelle.stamm));
    assert.deepEqual(zeilen(arbeit, "rev-list", "HEAD^1..HEAD"), zeilen(quelle.ordner, "rev-list", `${geprueft}^1..${geprueft}`));
  });
}

test("CI-Checkout, tests in der Merge-Schlange: die merge-base ist der noch nicht gemergte Eintrag davor", async (t) => {
  const { quelle, arbeit } = await vorDemTeststart(t, IN_DER_SCHLANGE);
  assert.equal(git(arbeit, "merge-base", "HEAD", `origin/${quelle.stamm}`), quelle.davor);
  assert.deepEqual(zeilen(arbeit, "diff", "--name-status", `origin/${quelle.stamm}...HEAD`), ["A\tsrc/neu.js"]);
});
