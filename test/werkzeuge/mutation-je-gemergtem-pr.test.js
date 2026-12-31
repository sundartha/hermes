import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { LANGE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { arbeitsplatz, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import { EREIGNISSE, GRUEN, gruppe, laeuft, laufendeSchritte, runnerUmgebung, textMitAusdruecken, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW_ORDNER = resolve(import.meta.dirname, "../../.github/workflows");
const MUTATIONSPRUEFUNG = /pruefen\.mjs mutation\b|ci-issues\.mjs --mutation-nach-merge\b/;
const AUSWERTUNG = /node tools\/ci-issues\.mjs --mutation-nach-merge\b/;
const TYPEN_OHNE_ANGABE = ["opened", "synchronize", "reopened"];
const CHECKOUT = /^actions\/checkout@/;
const DOWNLOAD = /^actions\/download-artifact@/;
const CHROMIUM = "./.github/actions/chromium";
const TIEFE_OHNE_ANGABE = 1;
const TOKEN = LANGE_TOKEN.githubPat;
const JUENGSTER_CI_LAUF = 4711;
const AELTERER_CI_LAUF = 4700;

const mutationWorkflow = () => workflow("mutation.yml");

function geschlossen({ merged, basis = "master", nummer = 101, kopf = "kopf-101", mergeCommit = "gemergt", masterSpitze = "spitze" }) {
  const vorlage = EREIGNISSE.pull_request_gemergt;
  const pullRequest = { ...vorlage.event.pull_request, number: nummer, merged, merge_commit_sha: mergeCommit, head: { sha: kopf }, base: { sha: "basis", ref: basis } };
  return { ...vorlage, sha: masterSpitze, token: TOKEN, event: { ...vorlage.event, pull_request: pullRequest } };
}

function amPr(action) {
  const { event, ...rest } = EREIGNISSE.pull_request;
  return { ...rest, event: { ...event, action, pull_request: { ...event.pull_request, merged: false, base: { sha: "basis", ref: "master" } } } };
}

function wirdAusgeloest(ausloeser, { event_name: name, event }) {
  if (!Object.hasOwn(ausloeser, name)) return false;
  const { types = name === "pull_request" ? TYPEN_OHNE_ANGABE : undefined, branches } = ausloeser[name] ?? {};
  const zweig = name === "pull_request" ? event.pull_request.base.ref : "master";
  return (types === undefined || types.includes(event.action)) && (branches === undefined || branches.includes(zweig));
}

function gestarteteJobs({ jobs }, github, ergebnisse = {}) {
  const stand = {};
  const abschluss = (name) => {
    if (stand[name] !== undefined) return stand[name];
    const vorher = [jobs[name].needs ?? []].flat();
    const needs = Object.fromEntries(vorher.map((anderer) => [anderer, abschluss(anderer)]));
    const alle = Object.values(needs).map(({ result }) => result);
    const status = { ...GRUEN, success: () => alle.every((result) => result === "success"), failure: () => alle.includes("failure") };
    const startet = laeuft(jobs[name].if, { github, inputs: {}, needs }, status);
    stand[name] = startet ? { result: "success", outputs: {}, ...ergebnisse[name] } : { result: "skipped", outputs: {} };
    return stand[name];
  };
  return Object.keys(jobs).filter((name) => abschluss(name).result !== "skipped");
}

const MIT_CODE_UNTER_SRC = { mutanten: { outputs: { geaendert: "ja", teile: "[1]", betroffen: "false", pr_lauf: "" } } };

function gestarteteMutationsjobs(github) {
  return readdirSync(WORKFLOW_ORDNER).flatMap((datei) => {
    const inhalt = workflow(datei);
    if (!wirdAusgeloest(inhalt.on, github)) return [];
    const gestartet = gestarteteJobs(inhalt, github, MIT_CODE_UNTER_SRC);
    const mitMutation = gestartet.filter((name) => MUTATIONSPRUEFUNG.test(JSON.stringify(inhalt.jobs[name])));
    return mitMutation.map((name) => `${datei}: ${name}`);
  });
}

const ZEITPUNKTE = [
  ["ein PR geöffnet wird", amPr("opened"), []],
  ["in einen PR hochgeladen wird", amPr("synchronize"), []],
  ["ein PR wieder geöffnet wird", amPr("reopened"), []],
  ["ein PR in der Merge-Schlange geprüft wird", EREIGNISSE.merge_group, []],
  ["ein Commit auf master landet, denn dafür gibt es schon den Lauf zum gemergten PR", EREIGNISSE.push, []],
  ["der Tageslauf startet", EREIGNISSE.schedule, []],
  ["ein PR ohne Merge geschlossen wird", geschlossen({ merged: false }), []],
  ["ein PR in einen anderen Zweig als master gemergt wird", geschlossen({ merged: true, basis: "neben" }), []],
  ["ein PR nach master gemergt wird", geschlossen({ merged: true }), ["mutation.yml: mutanten", "mutation.yml: mutation", "mutation.yml: mutation-nach-merge"]],
];

for (const [wann, github, erwartet] of ZEITPUNKTE) {
  test(`${erwartet.length === 0 ? "Keine Mutationsprüfung läuft" : "Genau eine Mutationsprüfung läuft"}, wenn ${wann}`, () => {
    assert.deepEqual(gestarteteMutationsjobs(github), erwartet);
  });
}

function git(ordner, ...argumente) {
  return execFileSync("git", argumente, { cwd: ordner, encoding: "utf8", env: runnerUmgebung(), stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function zeilen(ordner, ...argumente) {
  return git(ordner, ...argumente).split("\n").filter(Boolean);
}

function commit(ordner, dateien) {
  schreibeDateien(ordner, dateien);
  git(ordner, "add", ".");
  git(ordner, "commit", "-qm", Object.keys(dateien).join(", "));
  return git(ordner, "rev-parse", "HEAD");
}

function masterMitDreiGemergtenPrs(ordner) {
  mkdirSync(ordner);
  git(ordner, "init", "-q", "-b", "master");
  git(ordner, "config", "user.email", "t@example.invalid");
  git(ordner, "config", "user.name", "t");
  git(ordner, "config", "uploadpack.allowAnySHA1InWant", "true");
  commit(ordner, { "alt.txt": "erster Commit" });
  git(ordner, "branch", "fremd/zweig");
  const vorDenPrs = commit(ordner, { "alt.txt": "zweiter Commit" });
  const a = commit(ordner, { "src/a.js": "a", "test/a.test.js": "a" });
  const b = commit(ordner, { "src/b.js": "b" });
  const nurTests = commit(ordner, { "test/c.test.js": "c" });
  const masterSpitze = commit(ordner, { "src/spaeter.js": "ein PR danach" });
  return { ordner, masterSpitze, vorher: { a: vorDenPrs, b: a, nurTests: b }, mergeCommits: { a, b, nurTests } };
}

function auschecken(arbeit, { quelle, job, github }) {
  const { with: eingaben = {} } = job.steps.find(({ uses }) => CHECKOUT.test(String(uses)));
  const stand = textMitAusdruecken(eingaben.ref ?? "", { github }) || "refs/heads/master";
  const tiefe = Number(eingaben["fetch-depth"] ?? TIEFE_OHNE_ANGABE);
  git(arbeit, "init", "-q");
  git(arbeit, "remote", "add", "origin", pathToFileURL(quelle.ordner).href);
  git(arbeit, "fetch", "-q", "--no-tags", ...(tiefe > 0 ? [`--depth=${tiefe}`, "origin", stand] : ["origin", "+refs/heads/*:refs/remotes/origin/*"]));
  git(arbeit, "checkout", "-q", "--detach", tiefe > 0 ? "FETCH_HEAD" : stand.replace(/^refs\/heads\//, "origin/"));
}

const NODE_ATTRAPPE = `#!/bin/bash
set -euo pipefail
case " $* " in
  *"pruefen.mjs mutation "*"--zaehlen "*) modus=zaehlen; echo 'teile=[1,2]' >> "$GITHUB_OUTPUT" ;;
  *"pruefen.mjs mutation "*) modus=mutation; env > "$GESEHEN/umgebung" ;;
  *"pruefen.mjs widget-browser "*) modus=widget-browser; echo "{\\"betroffen\\":$WIDGET_BETROFFEN,\\"dateien\\":[]}" ;;
  *) exit 0 ;;
esac
while [ "$1" != "--basis" ]; do shift; done
git diff --name-only "$2" > "$GESEHEN/$modus"
`;

const GH_ATTRAPPE = `#!/bin/bash
set -euo pipefail
[ -n "\${GH_TOKEN:-\${GITHUB_TOKEN:-}}" ] || { echo "gh: kein Token" >&2; exit 4; }
[ -z "$GITHUB_STOERUNG" ] || { echo "gh: HTTP 502" >&2; exit 1; }
[[ "$*" == *actions/workflows/ci.yml/runs* ]] || { echo "gh: HTTP 404" >&2; exit 1; }
kopf=; ereignis=; filter=.
if [[ "$*" =~ head_sha=([^\\&\\ ]+) ]]; then kopf="\${BASH_REMATCH[1]}"; fi
if [[ "$*" =~ event=([^\\&\\ ]+) ]]; then ereignis="\${BASH_REMATCH[1]}"; fi
while [ $# -gt 0 ]; do
  case "$1" in -q|--jq) filter="$2"; shift ;; esac
  shift
done
jq --arg kopf "$kopf" --arg ereignis "$ereignis" '.workflow_runs |= map(select(($kopf == "" or .head_sha == $kopf) and ($ereignis == "" or .event == $ereignis)))' <<< "$CI_LAEUFE" | jq -r "$filter"
`;

function attrappe(platz, name, inhalt) {
  writeFileSync(join(platz.bin, name), inhalt);
  chmodSync(join(platz.bin, name), 0o755);
}

const LAEUFE_DES_PR = [
  { id: 4800, head_sha: "kopf-eines-anderen-pr", event: "pull_request" },
  { id: JUENGSTER_CI_LAUF, head_sha: "kopf-101", event: "pull_request" },
  { id: AELTERER_CI_LAUF, head_sha: "kopf-101", event: "pull_request" },
];

async function jobLaeuft(t, name, { quelle, kontext, zusatzUmgebung }) {
  const platz = arbeitsplatz(`mutation-je-merge-${name}`);
  t.after(platz.aufraeumen);
  const gesehen = join(platz.ordner, "gesehen");
  mkdirSync(gesehen);
  attrappe(platz, "node", NODE_ATTRAPPE);
  attrappe(platz, "gh", GH_ATTRAPPE);
  auschecken(platz.arbeit, { quelle, job: mutationWorkflow().jobs[name], github: kontext.github });
  const lauf = await jobAusfuehren(mutationWorkflow(), name, { kontext, platz, zusatzUmgebung: { ...zusatzUmgebung, GESEHEN: gesehen, GITHUB_REPOSITORY: "sundartha/hermes" } });
  const protokoll = lauf.gelaufen.map(({ schritt, ausgabe }) => `${schritt.name}: ${ausgabe}`).join("\n");
  const gesehenVon = (modus) => (existsSync(join(gesehen, modus)) ? readFileSync(join(gesehen, modus), "utf8").split("\n").filter(Boolean) : undefined);
  return { ...lauf, protokoll, gesehenVon, arbeit: platz.arbeit };
}

async function nachDemMerge(t, { pr, ciLaeufe = LAEUFE_DES_PR, stoerung = "", widgetBetroffen = false }) {
  const ablage = arbeitsplatz("mutation-je-merge-quelle");
  t.after(ablage.aufraeumen);
  const quelle = masterMitDreiGemergtenPrs(join(ablage.ordner, "quelle"));
  const github = geschlossen({ merged: true, mergeCommit: quelle.mergeCommits[pr], masterSpitze: quelle.masterSpitze });
  const zusatzUmgebung = { CI_LAEUFE: JSON.stringify({ workflow_runs: ciLaeufe }), GITHUB_STOERUNG: stoerung, WIDGET_BETROFFEN: String(widgetBetroffen) };
  const zaehlen = await jobLaeuft(t, "mutanten", { quelle, kontext: { github, inputs: {} }, zusatzUmgebung });
  assert.equal(zaehlen.rot, false, `Der Job „Mutanten zählen“ ist rot:\n${zaehlen.protokoll}`);
  const needs = { mutanten: { result: "success", outputs: zaehlen.ausgaben } };
  const kontext = { github, inputs: {}, needs, strategy: { "job-index": 1, "job-total": 2 }, matrix: { teil: 2 } };
  const teileLaufen = laeuft(mutationWorkflow().jobs.mutation.if, kontext);
  const teil = teileLaufen ? await jobLaeuft(t, "mutation", { quelle, kontext, zusatzUmgebung }) : undefined;
  assert.equal(teil?.rot ?? false, false, `Der Mutationsteil ist rot:\n${teil?.protokoll}`);
  return { quelle, zaehlen, teil, kontext };
}

for (const [pr, was, dateien] of [
  ["a", "PR A, nach dem schon weitere PRs gelandet sind", ["src/a.js", "test/a.test.js"]],
  ["b", "PR B, der direkt nach PR A gelandet ist", ["src/b.js"]],
]) {
  test(`Die Mutationsprüfung zu ${was}, sieht nur dessen eigene Änderungen`, async (t) => {
    const { zaehlen, teil } = await nachDemMerge(t, { pr });
    assert.deepEqual(
      { gezaehlt: zaehlen.gesehenVon("zaehlen"), geprueft: teil?.gesehenVon("mutation"), widgetAuswahl: zaehlen.gesehenVon("widget-browser") },
      { gezaehlt: dateien, geprueft: dateien, widgetAuswahl: dateien },
    );
  });
}

test("Der Mutationsteil holt nur den gemergten Commit und seinen Elternteil, und origin/master ist dieser Elternteil", async (t) => {
  const { quelle, teil } = await nachDemMerge(t, { pr: "a" });
  assert.ok(teil, "Zu einem PR mit Code unter src/ läuft ein Mutationsteil");
  assert.deepEqual(zeilen(teil.arbeit, "for-each-ref", "--format=%(refname) %(objectname)"), [`refs/remotes/origin/master ${quelle.vorher.a}`]);
  assert.deepEqual(zeilen(teil.arbeit, "rev-list", "HEAD"), [quelle.mergeCommits.a, quelle.vorher.a]);
});

test("Ändert ein gemergter PR nur Tests, endet das Zählen grün ohne Installation, und kein Mutationsteil startet", async (t) => {
  const { zaehlen, teil } = await nachDemMerge(t, { pr: "nurTests" });
  const aktionen = zaehlen.gelaufen.flatMap(({ schritt: { uses } }) => (uses === undefined || CHECKOUT.test(uses) ? [] : [uses]));
  assert.deepEqual(aktionen, [], "Aktionen nach dem Checkout");
  assert.equal(zaehlen.gesehenVon("zaehlen"), undefined, "Es werden keine Mutanten gezählt");
  assert.equal(teil, undefined, "Es startet kein Mutationsteil");
});

function aufzeichnungLaden(kontext) {
  const { mutation } = mutationWorkflow().jobs;
  const laden = laufendeSchritte(mutation, kontext).filter(({ uses, with: eingaben }) => DOWNLOAD.test(String(uses)) && String(eingaben?.pattern).startsWith("testlauf-"));
  return laden.map(({ with: eingaben, "continue-on-error": darfScheitern = false }) => ({
    lauf: textMitAusdruecken(eingaben["run-id"] ?? "", kontext),
    angemeldet: textMitAusdruecken(eingaben["github-token"] ?? "", kontext) === TOKEN,
    ordner: eingaben.path,
    ohneUnterordner: eingaben["merge-multiple"],
    darfScheitern,
  }));
}

test("Der Mutationsteil lädt die Aufzeichnung der Tests aus dem jüngsten CI-Lauf zum letzten Stand des PR, und ein Fehler beim Laden macht ihn nicht rot", async (t) => {
  const { kontext } = await nachDemMerge(t, { pr: "a" });
  assert.deepEqual(aufzeichnungLaden(kontext), [{ lauf: "4711", angemeldet: true, ordner: "abdeckung", ohneUnterordner: true, darfScheitern: true }]);
});

for (const [fall, optionen] of [
  ["es zum letzten Stand des PR keinen CI-Lauf gibt", { ciLaeufe: [] }],
  ["GitHub auf die Frage nach dem CI-Lauf nicht antwortet", { stoerung: "HTTP 502" }],
]) {
  test(`Die Mutationsprüfung läuft auch ohne Aufzeichnung der Tests und bleibt davon grün, wenn ${fall}`, async (t) => {
    const { teil, kontext } = await nachDemMerge(t, { pr: "a", ...optionen });
    assert.deepEqual(teil?.gesehenVon("mutation"), ["src/a.js", "test/a.test.js"], "Der Teil prüft die Änderungen des PR");
    assert.deepEqual(aufzeichnungLaden(kontext).filter(({ darfScheitern }) => !darfScheitern), [], "Kein Laden, das den Teil rot machen kann");
  });
}

test("Der zweite von zwei Mutationsteilen kennt seine Nummer, die Testdatenbanken und den Ordner der Aufzeichnung", async (t) => {
  const { teil } = await nachDemMerge(t, { pr: "a" });
  const umgebung = new Set(teil?.gesehenVon("umgebung"));
  const noetig = [
    "TEIL=1",
    "TEILE=2",
    "MUTATION_ABDECKUNG=abdeckung",
    "MUTANTEN_STELLEN=stellen/mutanten.json",
    "HERMES_TEST_POSTGRES_URL=postgres://postgres@localhost:5432/postgres",
    "HERMES_TEST_PGBOUNCER_URL=postgres://postgres@localhost:6432/postgres",
  ];
  assert.deepEqual(noetig.filter((eintrag) => !umgebung.has(eintrag)), [], "Diese Angaben fehlen dem Mutationsteil");
});

for (const [betroffen, erwartet] of [[true, 1], [false, 0]]) {
  test(`Der Mutationsteil richtet das feste Chromium ${betroffen ? "ein" : "nicht ein"}, wenn der PR die Widget-Browsertests ${betroffen ? "betrifft" : "nicht betrifft"}`, async (t) => {
    const { teil } = await nachDemMerge(t, { pr: "a", widgetBetroffen: betroffen });
    assert.ok(teil, "Zu einem PR mit Code unter src/ läuft ein Mutationsteil");
    const chromium = teil.gelaufen.filter(({ schritt }) => schritt.uses === CHROMIUM);
    const pruefung = teil.gelaufen.filter(({ schritt }) => /chrome-pruefen/.test(schritt.run ?? ""));
    assert.deepEqual({ eingerichtet: chromium.length, geprueft: pruefung.length }, { eingerichtet: erwartet, geprueft: erwartet });
  });
}

const AUSGAENGE = [
  ["das Zählen rot wurde", { mutanten: { result: "failure" } }],
  ["ein Mutationsteil rot wurde", { ...MIT_CODE_UNTER_SRC, mutation: { result: "failure" } }],
  ["ein Mutationsteil abgebrochen wurde", { ...MIT_CODE_UNTER_SRC, mutation: { result: "cancelled" } }],
];

for (const [ausgang, ergebnisse] of AUSGAENGE) {
  test(`Die Auswertung, die das Folge-Issue anlegt, läuft auch, wenn ${ausgang}`, () => {
    const gestartet = gestarteteJobs(mutationWorkflow(), geschlossen({ merged: true }), ergebnisse);
    assert.ok(gestartet.includes("mutation-nach-merge"), `Gestartet sind nur: ${gestartet.join(", ")}`);
  });
}

test("Ein roter Mutationsteil bricht die übrigen Teile nicht ab, sonst fehlten ihre Funde im Folge-Issue", () => {
  const { mutation } = mutationWorkflow().jobs;
  assert.equal(mutation.strategy["fail-fast"], false);
});

test("Die Jobs heißen so, wie die Auswertung sie sucht, sonst entsteht nie ein Folge-Issue", () => {
  const kontext = { matrix: { teil: 2 }, strategy: { "job-total": 3 } };
  const namen = Object.values(mutationWorkflow().jobs).map(({ name }) => textMitAusdruecken(name, kontext));
  assert.deepEqual(namen, ["Mutanten zählen", "Mutation 2/3", "Mutation nach dem Merge"]);
});

test("Die Auswertung bekommt die Nummer des gemergten PR und das Token ihres Laufs", () => {
  const { steps } = mutationWorkflow().jobs["mutation-nach-merge"];
  const aufrufe = steps.filter(({ run }) => AUSWERTUNG.test(run ?? ""));
  const umgebungen = aufrufe.map((schritt) => umgebungVon(schritt, { github: geschlossen({ merged: true, nummer: 101 }), secrets: { GITHUB_TOKEN: TOKEN } }));
  assert.deepEqual(umgebungen, [{ GITHUB_TOKEN: TOKEN, PR_NUMMER: "101" }]);
});

test("Der nächste Merge bricht einen laufenden Mutationslauf nicht ab und verdrängt keinen wartenden: zwei gemergte PRs teilen sich keine Gruppe", () => {
  const { concurrency, jobs } = mutationWorkflow();
  const angaben = [concurrency, ...Object.values(jobs).map((job) => job.concurrency)].flatMap((angabe) => angabe ?? []);
  const gruppenVon = (github) => angaben.map((angabe) => gruppe(typeof angabe === "string" ? { group: angabe } : angabe, { github }));
  const erster = gruppenVon(geschlossen({ merged: true, nummer: 101, kopf: "kopf-101", mergeCommit: "gemergt-101" }));
  const zweiter = gruppenVon(geschlossen({ merged: true, nummer: 102, kopf: "kopf-102", mergeCommit: "gemergt-102" }));
  assert.deepEqual(erster.filter((name) => zweiter.includes(name)), []);
});

test("Nur die Auswertung darf Issues schreiben; Zählen und Mutationsteile führen Code aus dem PR aus und dürfen nur lesen", () => {
  const { permissions, jobs } = mutationWorkflow();
  assert.deepEqual(Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, job.permissions ?? permissions])), {
    mutanten: { contents: "read", actions: "read" },
    mutation: { contents: "read", actions: "read" },
    "mutation-nach-merge": { contents: "read", actions: "read", "pull-requests": "read", issues: "write" },
  });
});
