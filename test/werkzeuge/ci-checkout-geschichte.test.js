import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { RENDER_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { arbeitsplatz, jobAusfuehren } from "../helpers/workflow-aufruf.js";
import { AUFRUF_EINGABEN, EREIGNISSE, PR, laeuft, runnerUmgebung, workflow } from "../helpers/workflow-ausdruck.js";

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
const AUFRUF_MIT_ALLEM = { ...AUFRUF_EINGABEN, mit_gitleaks: true, mit_semgrep: true };
const WERKZEUG_FAELLE = [
  { titel: "Secret-Scan in pruefungen am PR", job: "pruefungen", ereignis: "pull_request", werkzeug: /pruefen\.mjs"? gitleaks/, liestCommits: true },
  { titel: "Secret-Scan in pruefungen in der Merge-Schlange", job: "pruefungen", ereignis: "merge_group", werkzeug: /pruefen\.mjs"? gitleaks/, liestCommits: true },
  { titel: "Secret-Scan in pruefungen im Aufruf, Basis in der Schlange mehrere Commits zurück", job: "pruefungen", ereignis: "merge_group", werkzeug: /pruefen\.mjs"? gitleaks/, liestCommits: true, basis: "abzweig", stamm: "main", inputs: AUFRUF_MIT_ALLEM },
  { titel: "Semgrep am PR", job: "semgrep", ereignis: "pull_request", werkzeug: /pruefen\.mjs"? semgrep/ },
  { titel: "Semgrep in der Merge-Schlange", job: "semgrep", ereignis: "merge_group", werkzeug: /pruefen\.mjs"? semgrep/ },
  { titel: "Semgrep im Aufruf, Basis in der Schlange mehrere Commits zurück", job: "semgrep", ereignis: "merge_group", werkzeug: /pruefen\.mjs"? semgrep/, basis: "abzweig", stamm: "main", inputs: AUFRUF_MIT_ALLEM },
  { titel: "Mutanten zählen am PR", job: "mutanten", ereignis: "pull_request", werkzeug: /pruefen\.mjs mutation --zaehlen/ },
  { titel: "Widget-Auswahl am PR", job: "widget-auswahl", ereignis: "pull_request", werkzeug: /pruefen\.mjs widget-browser/ },
  { titel: "Widget-Auswahl in der Merge-Schlange", job: "widget-auswahl", ereignis: "merge_group", werkzeug: /pruefen\.mjs widget-browser/ },
];
const SECRET_SCAN_AM_PR = WERKZEUG_FAELLE.find(({ job, ereignis }) => job === "pruefungen" && ereignis === "pull_request");
const INSTALLATION = ["curl", "sha256sum", "tar", "python3"];
const WERKZEUG_ATTRAPPE = `#!/bin/bash
set -euo pipefail
while [ $# -gt 0 ] && [ "$1" != "--basis" ]; do shift; done
[ $# -ge 2 ] || exit 0
git diff --name-status "$2" > "$GESEHEN/dateien"
git rev-list "$2..HEAD" > "$GESEHEN/commits"
git log -p "$2..HEAD" > "$GESEHEN/inhalt"
echo '{"betroffen":false,"dateien":[]}'
`;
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
  git(ordner, "commit", "-qm", `${pfad} geändert`);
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
  commit(ordner, "zugang.txt", RENDER_SCHLUESSEL_BEISPIEL);
  git(ordner, "rm", "-q", "zugang.txt");
  git(ordner, "commit", "-qm", "Zugang wieder entfernt");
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

function eigenerCheckout(job) {
  const { steps = [] } = WORKFLOW.jobs[job];
  return steps.find(({ uses, with: eingaben }) => CHECKOUT.test(String(uses)) && !eingaben?.repository);
}

function auschecken(arbeit, quelle, { job, ereignis }) {
  const schritt = eigenerCheckout(job);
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

function kontextVon({ ereignis, inputs = {}, basis = "davor" }, quelle) {
  const vorlage = EREIGNISSE[ereignis];
  const event = {
    ...vorlage.event,
    repository: { ...vorlage.event.repository, default_branch: quelle.stamm },
    ...(ereignis === "pull_request" ? { pull_request: { ...vorlage.event.pull_request, base: { sha: quelle.abzweig } } } : { merge_group: { ...vorlage.event.merge_group, base_sha: quelle[basis] } }),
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

function bisZumWerkzeug({ job, werkzeug }, kontext) {
  const { steps } = WORKFLOW.jobs[job];
  const start = steps.findIndex(({ run, if: bedingung }) => werkzeug.test(String(run ?? "")) && laeuft(bedingung, kontext));
  assert.ok(start >= 0, `Der Job ${job} startet das Werkzeug nicht (${werkzeug})`);
  return { ...WORKFLOW, jobs: { [job]: { steps: steps.slice(0, start + 1) } } };
}

function attrappe(ordner, name, inhalt) {
  writeFileSync(join(ordner, name), inhalt);
  chmodSync(join(ordner, name), 0o755);
}

async function wasDasWerkzeugSieht(t, fall) {
  const platz = arbeitsplatz("ci-checkout-werkzeug");
  t.after(platz.aufraeumen);
  const quelle = baueQuelle(join(platz.ordner, "quelle"), fall.stamm ?? "master");
  auschecken(platz.arbeit, quelle, fall);
  const gesehen = join(platz.ordner, "gesehen");
  mkdirSync(gesehen);
  for (const name of INSTALLATION) attrappe(platz.bin, name, "#!/bin/sh\ncat > /dev/null\n");
  attrappe(platz.bin, "node", WERKZEUG_ATTRAPPE);
  const kontext = kontextVon(fall, quelle);
  const lauf = await jobAusfuehren(bisZumWerkzeug(fall, kontext), fall.job, { kontext, platz, zusatzUmgebung: { GESEHEN: gesehen } });
  const ausgabe = lauf.gelaufen.map(({ schritt, ausgabe: text }) => `${schritt.name}: ${text}`).join("\n");
  assert.equal(lauf.rot, false, `Der Job ist rot, fehlt ihm die Basis des Vergleichs?\n${ausgabe}`);
  assert.ok(existsSync(join(gesehen, "inhalt")), `Das Werkzeug lief nicht gegen eine Basis:\n${ausgabe}`);
  const lies = (name) => readFileSync(join(gesehen, name), "utf8");
  const zeilenAus = (name) => lies(name).split("\n").filter(Boolean);
  const geprueft = quelle.commits[fall.ereignis];
  const basis = fall.ereignis === "pull_request" ? `${geprueft}^1` : quelle[fall.basis ?? "davor"];
  return { quelle, geprueft, basis, dateien: zeilenAus("dateien"), commits: zeilenAus("commits"), inhalt: lies("inhalt") };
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

test("CI-Checkout: kein Job der CI holt fremde Zweige des Repos", (t) => {
  const mitCheckout = Object.keys(WORKFLOW.jobs).filter((job) => eigenerCheckout(job) !== undefined);
  assert.ok(mitCheckout.length > 0, "In ci.yml checkt kein Job das Repo aus");
  const platz = arbeitsplatz("ci-checkout-alle-jobs");
  t.after(platz.aufraeumen);
  const quelle = baueQuelle(join(platz.ordner, "quelle"), "master");
  const holtFremde = mitCheckout.filter((job) => {
    const arbeit = join(platz.arbeit, job);
    mkdirSync(arbeit);
    const eigenerRef = auschecken(arbeit, quelle, { job, ereignis: "pull_request" });
    return zeilen(arbeit, "for-each-ref", "--format=%(refname)").some((ref) => ref !== eigenerRef);
  });
  assert.deepEqual(holtFremde, [], "Diese Jobs holen beim Checkout alle Zweige. Das hing in der Merge-Schlange bis zu 13 Minuten");
});

for (const fall of WERKZEUG_FAELLE) {
  test(`CI-Checkout, ${fall.titel}: geprüft wird dieselbe Änderung wie im vollständigen Klon`, async (t) => {
    const { quelle, geprueft, basis, dateien, commits } = await wasDasWerkzeugSieht(t, fall);
    const erwartet = zeilen(quelle.ordner, "diff", "--name-status", basis, geprueft);
    assert.ok(erwartet.includes("A\tsrc/neu.js"), "Die Probe enthält eine geänderte Datei");
    assert.deepEqual(dateien, erwartet);
    if (fall.liestCommits) assert.deepEqual(commits, zeilen(quelle.ordner, "rev-list", `${basis}..${geprueft}`), "Dem Secret-Scan fehlen Commits");
  });
}

test("CI-Checkout, Secret-Scan am PR: ein Geheimnis, das ein späterer Commit wieder entfernt, wird noch durchsucht", async (t) => {
  const { dateien, inhalt } = await wasDasWerkzeugSieht(t, SECRET_SCAN_AM_PR);
  assert.ok(!dateien.some((zeile) => zeile.includes("zugang.txt")), "In der Probe ist das Geheimnis im letzten Stand entfernt");
  assert.ok(inhalt.includes(`+${RENDER_SCHLUESSEL_BEISPIEL}`), "Der Commit mit dem Geheimnis fehlt im Checkout, der Secret-Scan übersieht es");
});
