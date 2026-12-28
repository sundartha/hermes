import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

import { mutationUrteil } from "../../tools/pruefen.mjs";
import { ladeCiIssues } from "../helpers/ci-issues-laden.mjs";
import { LANGE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const ciIssues = await ladeCiIssues();

const BOT = "github-actions[bot]";
const ZEIT = "2026-12-10T10:00:00.1234567Z ";
const NULL_SHA = "0".repeat(40);
const SERVER = "https://github.com";
const REPO = "sundartha/hermes";
const EIGENER_PUSH_LAUF = "7000";
const FREMDTEXT_IM_LOG = "Fremdtext-aus-dem-Log-gehoert-nicht-ins-Issue";
const CI = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const JOB = parse(CI).jobs["mutation-nach-merge"];
const HERMES_EINGABEN = {};

const UEBERLEBT = { schluessel: "src/anrufe/frist.ts:12/3", mutation: "LogicalOperator: a && b", original: "a || b", ersatz: "a && b", ergebnis: "überlebt", unbemerkt: true };
const TEILWEISE = { schluessel: "src/anrufe/frist.ts:16/8", mutation: "BooleanLiteral: false", original: "true", ersatz: "false", ergebnis: "nicht zu Ende geprüft, 159 von 872 Tests", unbemerkt: true };
const FRIST = { schluessel: "src/anrufe/frist.ts:20/4", mutation: "EqualityOperator: a >= b", original: "a > b", ersatz: "a >= b", ergebnis: "nicht zu Ende geprüft, 40 von 872 Tests, Frist abgelaufen" };
const OHNE_ERGEBNIS = { schluessel: "src/nummern/binden.ts:7/5", mutation: "BooleanLiteral: true", original: "false", ersatz: "true", ergebnis: "ohne Ergebnis" };
const ZWEITER_OHNE_ERGEBNIS = { schluessel: "src/nummern/binden.ts:9/7", mutation: "BlockStatement: {}", original: "{ binde(); }", ersatz: "{}", ergebnis: "ohne Ergebnis" };
const GETOETET = { schluessel: "src/anrufe/frist.ts:14/6", mutation: "BlockStatement: {}", original: "{ ende(); }", ersatz: "{}", ergebnis: "getötet", test: "test/anrufe/frist.test.js (4 s, 2 Läufe)" };
const ZWEITER_UEBERLEBT = { schluessel: "src/billing/decke.ts:40/1", mutation: "ArithmeticOperator: a - b", original: "a + b", ersatz: "a - b", ergebnis: "überlebt", unbemerkt: true };
const ALTER_UEBERLEBT = { schluessel: "src/anrufe/frist.ts:99/9", mutation: "StringLiteral: \"\"", original: "\"alt\"", ersatz: "\"\"", ergebnis: "überlebt", unbemerkt: true };

const UEBERLEBT_ZEILE = "- `src/anrufe/frist.ts:12`: `a || b` → `a && b` (überlebt)";
const TEILWEISE_ZEILE = "- `src/anrufe/frist.ts:16`: `true` → `false` (nicht zu Ende geprüft, 159 von 872 Tests)";
const FRIST_ZEILE = "- `src/anrufe/frist.ts:20`: `a > b` → `a >= b` (nicht zu Ende geprüft, 40 von 872 Tests, Frist abgelaufen)";
const ZWEITER_UEBERLEBT_ZEILE = "- `src/billing/decke.ts:40`: `a + b` → `a - b` (überlebt)";

const AUFTRAG_VERHALTEN = `Diese Fehler hat das Werkzeug absichtlich eingebaut, und kein gelaufener Test wurde rot. Das ist ein Hinweis auf eine mögliche Lücke. Gesucht ist das Verhalten, das ungeschützt ist, nicht ein Test je Zeile.

Beantworte für jede Stelle der Reihe nach:

1. Trage den Fehler von Hand ein und lass den Test laufen, der dieses Verhalten prüfen soll. Wird er rot, ist die Stelle abgedeckt.
2. Bemerkt ein Kunde, ein Angerufener, der Betreiber oder ein anderes System den Unterschied, in einem Zustand, den es im Betrieb gibt? Wenn nein: Entferne überflüssigen Code, oder begründe am Code in einem Satz, warum der Fehler harmlos ist.
3. Ist klar, welches Verhalten richtig ist? Wenn nein: Frag nach, statt den heutigen Stand festzuschreiben.
4. Sonst schütze das gewollte Verhalten mit einem Test nach den Testregeln in CLAUDE.md. Schärfe lieber einen vorhandenen. Mit dem Fehler ist er rot, ohne ihn grün.

Halte das Ergebnis je Stelle fest und schließe das Issue.`;
const AUFTRAG_AUSFALL = "Auftrag: Finde im Lauf, warum hier kein Ergebnis vorliegt, beseitige die Ursache und schließe das Issue.";

const LOG_OHNE_DATENZEILEN = [
  "### Mutation 1/2 auf den geänderten Zeilen unter src/",
  "",
  "0 von 1 Mutanten getötet, 1 nicht getötet, 1.5 min.",
  "",
  "| Mutant | Mutation | Ergebnis |",
  "|---|---|---|",
  "| `src/anrufe/frist.ts:12/3` | `LogicalOperator: a && b` | überlebt |",
].map((zeile) => `${ZEIT}${zeile}`).join("\n");

function mitUmgebung(werte, wirkung) {
  const namen = ["TEIL", "TEILE", "PR_TEXT", "GITHUB_STEP_SUMMARY"];
  const vorher = Object.fromEntries(namen.map((name) => [name, process.env[name]]));
  for (const name of namen) delete process.env[name];
  Object.assign(process.env, werte);
  try {
    return wirkung();
  } finally {
    for (const [name, wert] of Object.entries(vorher)) wert === undefined ? delete process.env[name] : (process.env[name] = wert);
  }
}

function mutationsLog(mutanten, teil, teile) {
  const zeilen = [`${FREMDTEXT_IM_LOG} ${LANGE_TOKEN.githubPat}`];
  for (const { schluessel, mutation, ergebnis, test: toeter } of mutanten) zeilen.push(`${schluessel} ${mutation} → ${ergebnis} ${toeter ?? ""}`);
  const ausgabe = console.log;
  console.log = (text) => zeilen.push(...String(text).split("\n"));
  try {
    mitUmgebung({ TEIL: String(teil - 1), TEILE: String(teile) }, () => mutationUrteil(mutanten, 1.5));
  } finally {
    console.log = ausgabe;
  }
  return zeilen.map((zeile) => `${ZEIT}${zeile}`).join("\n");
}

class Welt {
  prs = {};
  commitPrs = {};
  vergleiche = {};
  laeufe = [];
  jobs = {};
  logs = {};
  issues = [];
  nebenlaeufig = [];
  kaputt = new Set();
  ereignisse = {};
  kommentare = [];
  blockiertVon = {};
  abgelehnteBlocker = new Set();
  blockerBeimStart = {};

  gemergterPr({ nummer, kopf, commits = [kopf], gemergt = true, basis = "master", text = null }) {
    this.prs[nummer] = { number: nummer, body: text, state: "closed", merged_at: gemergt ? "2026-12-10T12:00:00Z" : null, base: { ref: basis }, head: { sha: kopf }, html_url: `${SERVER}/${REPO}/pull/${nummer}` };
    for (const sha of commits) this.commitPrs[sha] = [...(this.commitPrs[sha] ?? []), nummer];
  }

  prLauf({ id, kopf, minute, teile, zaehlen = { status: "completed", conclusion: "success" }, eigenerJob = { status: "completed", conclusion: "success" } }) {
    this.laeufe.push({ id, head_sha: kopf, event: "pull_request", status: "completed", created_at: `2026-12-10T10:${String(minute).padStart(2, "0")}:00Z`, html_url: `${SERVER}/${REPO}/actions/runs/${id}` });
    const jobs = [
      { id: id * 100, name: "Prüfungen", status: "completed", conclusion: "success" },
      { id: id * 100 + 1, name: "Mutanten zählen", ...zaehlen },
      { id: id * 100 + 2, name: "CI", status: "completed", conclusion: "success" },
      { id: id * 100 + 3, name: "Mutation nach dem Merge", ...eigenerJob },
    ];
    teile.forEach((teil, index) => {
      const jobId = id * 100 + 10 + index;
      const { mutanten = [], status = "completed", ohneTabelle = false, log } = teil;
      const lebend = mutanten.some(({ ergebnis }) => ergebnis !== "getötet");
      const conclusion = teil.conclusion ?? (status === "completed" ? (lebend ? "failure" : "success") : null);
      jobs.push({ id: jobId, name: `Mutation ${index + 1}/${teile.length}`, status, conclusion });
      this.logs[jobId] = log ?? (ohneTabelle ? `${ZEIT}npx stryker run\n${ZEIT}Error: Stryker ist abgestuerzt\n` : mutationsLog(mutanten, index + 1, teile.length));
    });
    this.jobs[id] = jobs;
  }

  issue({ nummer, title, body = "", state = "open", grund = null, von = BOT, labels = [], abgenommen = [], blockiertVon = [] }) {
    const neu = { id: 4_000_000 + nummer, number: nummer, title, body, state, state_reason: grund, user: { login: von }, labels: [], created_at: "2026-12-10T13:00:00Z" };
    this.issues.push(neu);
    this.blockiertVon[nummer] = [...blockiertVon];
    this.ereignisse[nummer] = [];
    this.labelsAnbringen(nummer, [...labels, ...abgenommen]);
    for (const name of abgenommen) this.ereignisse[nummer].push({ event: "unlabeled", label: { name } });
    neu.labels = neu.labels.filter(({ name }) => !abgenommen.includes(name));
    return neu;
  }

  issueAnlegen({ title, labels = [], body = "" }) {
    return this.issue({ nummer: Math.max(900, ...this.issues.map((eintrag) => eintrag.number)) + 1, title, body, labels });
  }

  labelsAnbringen(nummer, namen) {
    const issue = this.issueMit(nummer);
    for (const name of namen) {
      issue.labels.push({ name });
      this.ereignisse[nummer].push({ event: "labeled", label: { name } });
      if (name === "archon") this.blockerBeimStart[nummer] = [...this.blockiertVon[nummer]];
    }
    return issue.labels;
  }

  issueMit(nummer) {
    const issue = this.issues.find(({ number }) => number === nummer);
    if (issue === undefined) throw new Error(`GitHub /issues/${nummer}: HTTP 404`);
    return issue;
  }

  blockerEintragen(nummer, issueId) {
    const blocker = this.issues.find(({ id }) => id === issueId);
    if (blocker === undefined) throw new Error(`GitHub: kein Issue hat die id ${issueId}: HTTP 404`);
    if (this.abgelehnteBlocker.has(blocker.number)) throw new Error(`GitHub: #${nummer} durch #${blocker.number} blockieren: HTTP 403`);
    if (this.blockiertVon[nummer].includes(blocker.number)) throw new Error(`GitHub: #${blocker.number} blockiert #${nummer} schon: HTTP 422`);
    this.blockiertVon[nummer].push(blocker.number);
    return this.issueMit(nummer);
  }

  issueAendern(nummer, koerper) {
    Object.assign(this.issueMit(nummer), koerper);
  }
}

function welt() {
  return new Welt();
}

function passtZuAbfrage(eintrag, abfrage) {
  const state = abfrage.get("state") ?? "open";
  const creator = abfrage.get("creator");
  const labels = abfrage.get("labels");
  const namen = eintrag.labels.map(({ name }) => name);
  return (state === "all" || eintrag.state === state) && (creator === null || eintrag.user.login === creator) && (labels === null || labels.split(",").every((label) => namen.includes(label)));
}

function issueListe(w, abfrage) {
  const treffer = w.issues.filter((eintrag) => passtZuAbfrage(eintrag, abfrage));
  return structuredClone(treffer.toSorted((erster, zweiter) => zweiter.number - erster.number));
}

const ISSUE_ANTWORTEN = {
  "": (w, nummer) => w.issueMit(nummer),
  "/events": (w, nummer) => w.ereignisse[nummer],
  "/dependencies/blocked_by": (w, nummer) => w.blockiertVon[nummer].map((blocker) => w.issueMit(blocker)),
  "/dependencies/blocking": (w, nummer) => w.issues.filter(({ number }) => w.blockiertVon[number].includes(nummer)),
};

const ISSUE_AENDERUNGEN = {
  "PATCH ": (w, nummer, koerper) => w.issueAendern(nummer, koerper),
  "POST /comments": (w, nummer, { body }) => w.kommentare.push({ nummer, body }),
  "POST /labels": (w, nummer, { labels }) => w.labelsAnbringen(nummer, labels),
  "POST /dependencies/blocked_by": (w, nummer, koerper) => w.blockerEintragen(nummer, koerper.issue_id),
};

function zuIssue(tabelle, w, { pfad, methode = "", koerper }) {
  const [, nummer, unterpfad] = /^\/issues\/(\d+)([^?]*)/.exec(pfad) ?? [];
  const antwortet = tabelle[`${methode}${unterpfad}`];
  if (antwortet === undefined) throw new Error(`unerwartete Anfrage ${methode}${pfad}`);
  w.issueMit(Number(nummer));
  return structuredClone(antwortet(w, Number(nummer), koerper));
}

function antwort(w, pfad) {
  const { pathname, searchParams } = new URL(pfad, "https://api.invalid");
  const vergleich = /^\/compare\/([0-9a-z]+)\.\.\.([0-9a-z]+)$/.exec(pathname);
  if (vergleich) {
    assert.notEqual(vergleich[1], NULL_SHA, "Bei before aus lauter Nullen wird nicht verglichen");
    const commits = w.vergleiche[`${vergleich[1]}...${vergleich[2]}`];
    assert.ok(commits, `unbekannter Vergleich ${pathname}`);
    return { total_commits: commits.length, commits: commits.map((sha) => ({ sha })) };
  }
  const commitPrs = /^\/commits\/([0-9a-z]+)\/pulls$/.exec(pathname);
  if (commitPrs) return (w.commitPrs[commitPrs[1]] ?? []).map((nummer) => structuredClone(w.prs[nummer]));
  const prTreffer = /^\/pulls\/(\d+)$/.exec(pathname);
  if (prTreffer) return structuredClone(w.prs[prTreffer[1]]);
  if (pathname === "/actions/workflows/ci.yml/runs") {
    const kopf = searchParams.get("head_sha");
    if (w.kaputt.has(kopf)) throw new Error(`GitHub ${pathname}: HTTP 502`);
    const event = searchParams.get("event");
    const workflow_runs = w.laeufe.filter((lauf) => (kopf === null || lauf.head_sha === kopf) && (event === null || lauf.event === event));
    return { total_count: workflow_runs.length, workflow_runs: structuredClone(workflow_runs) };
  }
  const jobsTreffer = /^\/actions\/runs\/(\d+)\/jobs$/.exec(pathname);
  if (jobsTreffer) {
    const jobs = w.jobs[jobsTreffer[1]] ?? [];
    return { total_count: jobs.length, jobs: structuredClone(jobs) };
  }
  if (pathname === "/issues") return issueListe(w, searchParams);
  return zuIssue(ISSUE_ANTWORTEN, w, { pfad });
}

function fakeGithub(w) {
  const gesendet = [];
  return {
    gesendet,
    lesen: async (pfad) => antwort(w, pfad),
    alleSeiten: async (pfad) => antwort(w, pfad),
    log: async (id) => {
      assert.ok(w.logs[id] !== undefined, `Log von Job ${id} wird nicht gebraucht`);
      return w.logs[id];
    },
    senden: async (pfad, methode, koerper) => {
      gesendet.push({ pfad, methode, koerper });
      if (pfad === "/issues" && methode === "POST") {
        for (const titel of w.nebenlaeufig.splice(0)) w.issueAnlegen({ title: titel, labels: ["archon", "bereich:tests"] });
        return structuredClone(w.issueAnlegen(koerper));
      }
      return zuIssue(ISSUE_AENDERUNGEN, w, { pfad, methode: `${methode} `, koerper });
    },
  };
}

async function auswerten(github, umgebung) {
  assert.equal(typeof ciIssues.mutationNachMerge, "function", "tools/ci-issues.mjs exportiert mutationNachMerge(github, umgebung) für den Modus --mutation-nach-merge");
  await ciIssues.mutationNachMerge(github, umgebung);
}

function pushUmgebung(vorher, nachher) {
  return { GITHUB_EVENT_NAME: "push", PUSH_VORHER: vorher, PUSH_NACHHER: nachher, GITHUB_RUN_ID: EIGENER_PUSH_LAUF, GITHUB_SERVER_URL: SERVER, GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: LANGE_TOKEN.githubPat };
}

function prUmgebung(nummer, laufId) {
  return { GITHUB_EVENT_NAME: "pull_request", PR_NUMMER: String(nummer), GITHUB_RUN_ID: String(laufId), GITHUB_SERVER_URL: SERVER, GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: LANGE_TOKEN.githubPat };
}

function angelegt(github) {
  return github.gesendet.filter(({ pfad, methode }) => pfad === "/issues" && methode === "POST").map(({ koerper }) => koerper);
}

function labelsVon(w, nummer) {
  const { labels } = w.issueMit(nummer);
  return labels.map(({ name }) => name).sort();
}

function zeileMit(body, inhalt) {
  return body.split("\n").find((zeile) => zeile.includes(inhalt));
}

function pruefeMutantenzeile(body, erwartet) {
  assert.ok(body.split("\n").includes(erwartet), `Listenpunkt „${erwartet}“ fehlt im Issue:\n${body}`);
}

function mutantenzeilen(body) {
  return body.split("\n").filter((zeile) => zeile.includes("`src/"));
}

function pruefeAuftrag(body, erwartet, andererAuftrag) {
  assert.ok(body.includes(erwartet), `Im Issue fehlt der Auftrag:\n${erwartet}\n\nDas Issue lautet:\n${body}`);
  assert.ok(!body.includes(andererAuftrag), `Dieser Auftrag passt nicht zu den Befunden:\n${andererAuftrag}`);
}

async function einzigesIssueNachPush(teile) {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a1"));
  const issues = angelegt(github);
  assert.equal(issues.length, 1, `Der gemergte PR bekommt genau ein Issue, angelegt wurden ${issues.length}`);
  return issues[0];
}

test("Ein Push mit zwei gemergten PRs, beide mit Überlebenden, legt zwei Issues an, je eins mit seiner Nummer", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a3", commits: ["a1", "a2", "a3"] });
  w.gemergterPr({ nummer: 102, kopf: "b1" });
  w.gemergterPr({ nummer: 555, kopf: "z9", commits: ["a2", "z9"], gemergt: false });
  w.vergleiche["c0...b1"] = ["a1", "a2", "a3", "b1"];
  w.prLauf({ id: 201, kopf: "a3", minute: 1, teile: [{ mutanten: [UEBERLEBT, GETOETET] }] });
  w.prLauf({ id: 202, kopf: "b1", minute: 2, teile: [{ mutanten: [ZWEITER_UEBERLEBT] }, { mutanten: [GETOETET] }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "b1"));
  const issues = angelegt(github);
  assert.deepEqual(issues.map(({ title }) => title).sort(), ["Mutation nach dem Merge: #101", "Mutation nach dem Merge: #102"], "Der PR, dessen letzter Commit nicht der letzte des Pushs ist, geht nicht verloren; der offene PR bekommt keins");
  const erstes = issues.find(({ title }) => title.endsWith("#101"));
  const zweites = issues.find(({ title }) => title.endsWith("#102"));
  pruefeMutantenzeile(erstes.body, UEBERLEBT_ZEILE);
  pruefeMutantenzeile(zweites.body, ZWEITER_UEBERLEBT_ZEILE);
  assert.equal(zeileMit(erstes.body, "src/billing/decke.ts:40"), undefined, "Jedes Issue nennt nur die Mutanten seines PRs");
  assert.equal(zeileMit(erstes.body, "src/anrufe/frist.ts:14"), undefined, "Getötete Mutanten stehen nicht im Issue");
});

test("Das Issue hat Titel, Labels, erste Zeile Kurz, Links auf PR und Lauf und den Auftrag an die Sitzung", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT, FRIST] }, { mutanten: [OHNE_ERGEBNIS, GETOETET] }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a1"));
  const [issue, ...weitere] = angelegt(github);
  assert.equal(weitere.length, 0);
  assert.equal(issue.title, "Mutation nach dem Merge: #101");
  assert.deepEqual(labelsVon(w, 901), ["archon", "bereich:tests"]);
  assert.match(issue.body.split("\n")[0], /^Kurz: \S/);
  assert.ok(issue.body.includes(`${SERVER}/${REPO}/pull/101`), "Link auf den PR fehlt");
  assert.ok(issue.body.includes(`${SERVER}/${REPO}/actions/runs/201`), "Link auf den Lauf fehlt");
  assert.deepEqual(mutantenzeilen(issue.body), [UEBERLEBT_ZEILE, FRIST_ZEILE]);
  pruefeMutantenzeile(issue.body, "- Mutation 2/2: 1 Fehler ohne Ergebnis");
  assert.equal(zeileMit(issue.body, "kein Ergebnis"), undefined, "Teile mit Ergebnis gelten nicht als ausgefallen");
  pruefeAuftrag(issue.body, AUFTRAG_VERHALTEN, AUFTRAG_AUSFALL);
});

test("Weder Token noch fremder Text aus dem Log kommen ins Issue oder in einen Aufruf", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a1"));
  assert.equal(angelegt(github).length, 1);
  const gesendet = JSON.stringify(github.gesendet);
  assert.ok(!gesendet.includes(LANGE_TOKEN.githubPat), "Kein Token im Issue");
  assert.ok(!gesendet.includes(FREMDTEXT_IM_LOG), "Nur Stelle, Code und Ergebnis der Fehler kommen aus dem Log");
});

test("Bei before aus lauter Nullen zählt nur der Commit after", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 102, kopf: "b1" });
  w.prLauf({ id: 202, kopf: "b1", minute: 2, teile: [{ mutanten: [ZWEITER_UEBERLEBT] }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung(NULL_SHA, "b1"));
  assert.deepEqual(angelegt(github).map(({ title }) => title), ["Mutation nach dem Merge: #102"]);
});

const BESTEHENDE_ISSUES = [
  ["offen mit archon", { labels: ["archon", "bereich:tests"] }],
  ["geschlossen und nie mit archon", { state: "closed", grund: "completed" }],
  ["offen mit von Hand abgenommenem archon", { labels: ["bereich:tests"], abgenommen: ["archon"] }],
  ["offen, alle Labels von Hand abgenommen", { abgenommen: ["archon", "bereich:tests"] }],
];

for (const [name, zustand] of BESTEHENDE_ISSUES) {
  test(`Ein bestehendes Issue mit passendem Titel, ${name}, verhindert ein zweites und bleibt, wie es ist`, async () => {
    const w = welt();
    w.gemergterPr({ nummer: 101, kopf: "a1", text: "Refs #80" });
    w.vergleiche["c0...a1"] = ["a1"];
    w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
    w.issue({ nummer: 80, title: "Anrufe enden pünktlich", von: "Antonio20045" });
    w.issue({ nummer: 950, title: "Mutation nach dem Merge: #101", ...zustand });
    const github = fakeGithub(w);
    await auswerten(github, pushUmgebung("c0", "a1"));
    assert.deepEqual(github.gesendet, [], "kein zweites Issue, kein Kommentar, keine Änderung");
  });
}

test("Ein Neustart des PR-Laufs nach dem Merge legt kein zweites Issue an, auch wenn archon abgenommen ist", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }], eigenerJob: { status: "in_progress", conclusion: null } });
  w.issue({ nummer: 950, title: "Mutation nach dem Merge: #101", labels: ["bereich:tests"], abgenommen: ["archon"] });
  const github = fakeGithub(w);
  await auswerten(github, prUmgebung(101, 201));
  assert.deepEqual(github.gesendet, []);
});

function weltMitLuecke(text) {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1", text });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
  return w;
}

function pruefeStartbereit(w, nummer, blocker) {
  assert.deepEqual(w.blockiertVon[nummer].toSorted((a, b) => a - b), blocker, `#${nummer} ist von diesen Issues blockiert`);
  assert.deepEqual(labelsVon(w, nummer), ["archon", "bereich:tests"], `Labels von #${nummer}`);
}

const URSPRUNG = { nummer: 80, title: "Anrufe enden pünktlich", von: "Antonio20045" };
const FRUEHERES = { nummer: 890, title: "Mutation nach dem Merge: #95", labels: ["archon", "bereich:tests"], blockiertVon: [80] };
const WARTEN = [
  ["wartet auf das offene Ursprungs-Issue", "Refs #80\n\n# Titel", [URSPRUNG], [80]],
  ["wartet nur auf das offene frühere Folge-Issue, wenn das Ursprungs-Issue geschlossen ist", "Refs #80", [{ ...URSPRUNG, state: "closed" }, FRUEHERES], [890]],
  ["wartet auf Ursprungs-Issue und früheres Folge-Issue, wenn beide offen sind", "Refs #80", [URSPRUNG, FRUEHERES], [80, 890]],
  ["ist sofort startbereit, wenn Ursprungs-Issue und früheres Folge-Issue geschlossen sind", "Refs #80", [{ ...URSPRUNG, state: "closed" }, { ...FRUEHERES, state: "closed" }], []],
  ["ist sofort startbereit, wenn der Pull Request kein Issue nennt", "Ein Text ohne Verweis", [URSPRUNG], []],
  ["ist sofort startbereit, wenn der Pull Request keinen Text hat", null, [URSPRUNG], []],
];

for (const [name, text, issues, blocker] of WARTEN) {
  test(`Ein neues Folge-Issue ${name}`, async () => {
    const w = weltMitLuecke(text);
    for (const issue of issues) w.issue(issue);
    await auswerten(fakeGithub(w), pushUmgebung("c0", "a1"));
    pruefeStartbereit(w, 901, blocker);
  });
}

test("Ein Folge-Issue bekommt archon erst, wenn alle Issues eingetragen sind, auf die es wartet", async () => {
  const w = weltMitLuecke("Refs #80");
  w.issue(URSPRUNG);
  w.issue(FRUEHERES);
  await auswerten(fakeGithub(w), pushUmgebung("c0", "a1"));
  assert.deepEqual(w.blockerBeimStart[901]?.toSorted((a, b) => a - b), [80, 890], "Diese Issues blockierten #901 in dem Moment, als es archon bekam");
});

test("Lehnt GitHub eine Abhängigkeit ab, bleibt das Folge-Issue ohne archon, steht aber schon beim Ursprungs-Issue, und der Lauf wird rot", async () => {
  const w = weltMitLuecke("Refs #80");
  w.issue(URSPRUNG);
  w.issue(FRUEHERES);
  w.abgelehnteBlocker.add(890);
  await assert.rejects(auswerten(fakeGithub(w), pushUmgebung("c0", "a1")), /#101: .*HTTP 403/);
  assert.deepEqual(labelsVon(w, 901), ["bereich:tests"]);
  assert.deepEqual(w.blockiertVon[901], [80], "Spätere Folge-Issues finden #901 nur über das Ursprungs-Issue");
});

const LIEGENGEBLIEBEN = { nummer: 901, title: "Mutation nach dem Merge: #101", labels: ["bereich:tests"] };
const NEUSTARTS = [
  ["trägt alle Abhängigkeiten nach, wenn noch keine eingetragen war", [URSPRUNG, FRUEHERES, LIEGENGEBLIEBEN], [80, 890]],
  ["trägt nur die fehlende Abhängigkeit nach, wenn eine schon eingetragen war", [URSPRUNG, FRUEHERES, { ...LIEGENGEBLIEBEN, blockiertVon: [80] }], [80, 890]],
  ["lässt es nicht auf ein jüngeres Folge-Issue warten, sonst warteten beide aufeinander", [URSPRUNG, LIEGENGEBLIEBEN, { ...FRUEHERES, nummer: 905 }], [80]],
  ["macht das älteste startbereit, wenn ein doppeltes jüngeres schon geschlossen ist", [URSPRUNG, LIEGENGEBLIEBEN, { ...LIEGENGEBLIEBEN, nummer: 902, state: "closed", grund: "not_planned" }], [80]],
];

for (const [name, issues, blocker] of NEUSTARTS) {
  test(`Blieb ein Folge-Issue nach einem Abbruch ohne archon liegen: Der Neustart ${name}`, async () => {
    const w = weltMitLuecke("Refs #80");
    for (const issue of issues) w.issue(issue);
    const github = fakeGithub(w);
    await auswerten(github, pushUmgebung("c0", "a1"));
    assert.deepEqual(angelegt(github), [], "Der Neustart legt kein zweites Issue an");
    pruefeStartbereit(w, 901, blocker);
  });
}

const PR_TEXTE = [
  ["Refs #80\n\n# Titel", 80],
  ["Einleitung\n\nRefs #80", 80],
  ["Refs #80\n\nRefs #80", 80],
  ["siehe Refs #80 im Text", undefined],
  ["Teil von #80", undefined],
  ["", undefined],
  [null, undefined],
];

for (const [text, erwartet] of PR_TEXTE) {
  test(`Das Ursprungs-Issue zum Pull-Request-Text ${JSON.stringify(text)} ist ${erwartet ?? "keins"}`, () => {
    assert.equal(typeof ciIssues.ursprungsNummer, "function", "tools/ci-issues.mjs exportiert ursprungsNummer(prText)");
    assert.equal(ciIssues.ursprungsNummer(text), erwartet);
  });
}

function folgeIssue(number, state) {
  return { id: 4_000_000 + number, number, state, title: `Mutation nach dem Merge: #${number - 800}`, user: { login: BOT } };
}

const WARTET_AUF = [
  ["nur das offene Ursprungs-Issue, wenn es noch kein Folge-Issue gibt", "open", [], [80]],
  ["das offene Ursprungs-Issue und das offene frühere Folge-Issue", "open", [folgeIssue(890, "open")], [80, 890]],
  ["das offene frühere Folge-Issue, nicht das geschlossene", "closed", [folgeIssue(890, "open"), folgeIssue(885, "closed")], [890]],
  ["alle offenen früheren Folge-Issues", "closed", [folgeIssue(890, "open"), folgeIssue(895, "open")], [890, 895]],
  ["kein gewöhnliches Issue, das am Ursprungs-Issue hängt", "closed", [{ ...folgeIssue(700, "open"), title: "Anrufe enden pünktlich, Teil 2" }], []],
  ["kein Issue eines Menschen mit demselben Titelanfang", "closed", [{ ...folgeIssue(890, "open"), user: { login: "Antonio20045" } }], []],
  ["weder sich selbst noch ein jüngeres Folge-Issue", "closed", [folgeIssue(901, "open"), folgeIssue(905, "open")], []],
  ["nichts, wenn das Ursprungs-Issue geschlossen ist und nichts daran hängt", "closed", [], []],
];

for (const [name, state, blockierte, erwartet] of WARTET_AUF) {
  test(`Folge-Issue #901 wartet auf: ${name}`, () => {
    assert.equal(typeof ciIssues.wartetAuf, "function", "tools/ci-issues.mjs exportiert wartetAuf({ nummer, ursprung, blockierte })");
    const ursprung = { id: 4_000_080, number: 80, state, title: "Anrufe enden pünktlich", user: { login: "Antonio20045" } };
    assert.deepEqual(ciIssues.wartetAuf({ nummer: 901, ursprung, blockierte }).map(({ number }) => number), erwartet);
  });
}

test("Ein älterer Lauf mit Überlebenden und ein jüngerer ohne ergeben kein Issue", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a2", commits: ["a1", "a2"] });
  w.vergleiche["c0...a2"] = ["a1", "a2"];
  w.prLauf({ id: 210, kopf: "a2", minute: 5, teile: [{ mutanten: [ALTER_UEBERLEBT] }] });
  w.prLauf({ id: 211, kopf: "a2", minute: 9, teile: [{ mutanten: [GETOETET] }] });
  w.prLauf({ id: 205, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a2"));
  assert.deepEqual(angelegt(github), [], "Nur der letzte Lauf auf dem Kopf-Commit zählt, auch nicht der Lauf eines früheren Kopf-Commits");
});

test("Hat der letzte Lauf Überlebende, nennt das Issue nur dessen Mutanten", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 210, kopf: "a1", minute: 5, teile: [{ mutanten: [ALTER_UEBERLEBT] }] });
  w.prLauf({ id: 211, kopf: "a1", minute: 9, teile: [{ mutanten: [UEBERLEBT] }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a1"));
  const [issue] = angelegt(github);
  pruefeMutantenzeile(issue.body, UEBERLEBT_ZEILE);
  assert.equal(zeileMit(issue.body, "src/anrufe/frist.ts:99"), undefined, "Mutanten älterer Läufe stehen nicht im Issue");
  assert.ok(issue.body.includes(`${SERVER}/${REPO}/actions/runs/211`), "Link auf den letzten Lauf");
});

const NICHT_FERTIG = [
  ["ein Mutationsjob läuft noch", { teile: [{ mutanten: [UEBERLEBT] }, { mutanten: [], status: "in_progress" }] }],
  ["ein Mutationsjob wartet noch", { teile: [{ mutanten: [UEBERLEBT] }, { mutanten: [], status: "queued" }] }],
  ["Mutanten zählen läuft noch", { teile: [], zaehlen: { status: "in_progress", conclusion: null } }],
];

for (const [name, lauf] of NICHT_FERTIG) {
  test(`Im Push-Fall tut der Lauf für einen PR nichts, wenn ${name}`, async () => {
    const w = welt();
    w.gemergterPr({ nummer: 101, kopf: "a1" });
    w.vergleiche["c0...a1"] = ["a1"];
    w.prLauf({ id: 201, kopf: "a1", minute: 1, eigenerJob: { status: "queued", conclusion: null }, ...lauf });
    const github = fakeGithub(w);
    await auswerten(github, pushUmgebung("c0", "a1"));
    assert.deepEqual(github.gesendet, []);
  });
}

test("Zwei gleichzeitig angelegte Issues: das jüngere wird als Doppelt zum älteren geschlossen", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
  w.nebenlaeufig.push("Mutation nach dem Merge: #101");
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a1"));
  const [aelteres, eigenes] = w.issues;
  assert.ok(aelteres.number < eigenes.number);
  const nachdem = github.gesendet.slice(1);
  assert.ok(nachdem.some(({ pfad, methode, koerper }) => pfad === `/issues/${eigenes.number}/comments` && methode === "POST" && koerper.body.includes(`Doppelt zu #${aelteres.number}`)), "Kommentar Doppelt zu #<älteres> am eigenen Issue");
  assert.equal(eigenes.state, "closed");
  assert.equal(eigenes.state_reason, "not_planned");
  assert.equal(aelteres.state, "open", "Das ältere bleibt offen");
  assert.deepEqual(labelsVon(w, eigenes.number), ["bereich:tests"], "Das doppelte Issue bekommt kein archon");
});

test("Ist das eigene Issue das ältere, schließt der Lauf nichts", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
  const github = fakeGithub(w);
  const senden = github.senden;
  github.senden = async (pfad, methode, koerper) => {
    const ergebnis = await senden(pfad, methode, koerper);
    if (pfad === "/issues" && methode === "POST") w.issueAnlegen({ title: koerper.title, labels: koerper.labels });
    return ergebnis;
  };
  await auswerten(github, pushUmgebung("c0", "a1"));
  assert.equal(w.issues[0].state, "open");
  assert.deepEqual(w.kommentare, [], "kein Issue bekommt einen Kommentar");
  assert.deepEqual(labelsVon(w, 901), ["archon", "bereich:tests"]);
});

test("Ein abgestürzter Mutationsteil ohne Ergebnistabelle steht als kein Ergebnis im Issue", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ ohneTabelle: true, conclusion: "failure" }, { mutanten: [GETOETET] }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a1"));
  const [issue, ...weitere] = angelegt(github);
  assert.equal(weitere.length, 0);
  assert.equal(issue.title, "Mutation nach dem Merge: #101");
  assert.ok(zeileMit(issue.body, "Mutation 1/2: kein Ergebnis (failure)"), "Zeile Mutation 1/2: kein Ergebnis (failure) fehlt");
  assert.equal(zeileMit(issue.body, "Mutation 2/2: kein Ergebnis"), undefined, "Der grüne Teil hat ein Ergebnis");
});

test("Ein abgebrochener Mutationsteil ohne Ergebnistabelle nennt seine conclusion", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [GETOETET] }, { ohneTabelle: true, conclusion: "cancelled" }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a1"));
  const [issue] = angelegt(github);
  assert.ok(zeileMit(issue.body, "Mutation 2/2: kein Ergebnis (cancelled)"));
});

test("Ein roter Job Mutanten zählen ergibt ein Issue ohne Ergebnis", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.vergleiche["c0...a1"] = ["a1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [], zaehlen: { status: "completed", conclusion: "failure" } });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "a1"));
  const [issue, ...weitere] = angelegt(github);
  assert.equal(weitere.length, 0);
  assert.equal(issue.title, "Mutation nach dem Merge: #101");
  assert.ok(zeileMit(issue.body, "Mutanten zählen: kein Ergebnis (failure)"), "Zeile Mutanten zählen: kein Ergebnis (failure) fehlt");
});

test("Überstand ein Fehler 159 von 872 passenden Tests unbemerkt, steht im Issue „nicht zu Ende geprüft, 159 von 872 Tests“ statt „überlebt“", async () => {
  const issue = await einzigesIssueNachPush([{ mutanten: [TEILWEISE] }]);
  assert.deepEqual(mutantenzeilen(issue.body), [TEILWEISE_ZEILE]);
});

test("Ist neben einem unbemerkten Fehler eine Frist abgelaufen, nennt das Issue beide mit ihrem jeweiligen Ergebnis", async () => {
  const issue = await einzigesIssueNachPush([{ mutanten: [FRIST] }, { mutanten: [TEILWEISE] }]);
  assert.deepEqual(mutantenzeilen(issue.body).sort(), [TEILWEISE_ZEILE, FRIST_ZEILE]);
});

test("Fällt ein Mutationsteil aus und lief im anderen nur eine Frist ab, nennt das Issue den Ausfall, aber keine Fristzeile", async () => {
  const issue = await einzigesIssueNachPush([{ ohneTabelle: true, conclusion: "failure" }, { mutanten: [FRIST] }]);
  pruefeMutantenzeile(issue.body, "- Mutation 1/2: kein Ergebnis (failure)");
  assert.deepEqual(mutantenzeilen(issue.body), []);
});

test("Ein roter Mutationsteil mit Überschrift, aber ohne lesbare Ergebnisse, steht als kein Ergebnis im Issue", async () => {
  const issue = await einzigesIssueNachPush([{ log: LOG_OHNE_DATENZEILEN, conclusion: "failure" }, { mutanten: [GETOETET] }]);
  pruefeMutantenzeile(issue.body, "- Mutation 1/2: kein Ergebnis (failure)");
});

test("Bleiben Fehler ohne Ergebnis, weil der Prüflauf abstürzte, meldet das Issue sie je Teil als Anzahl, auch wenn sonst nur Fristen abliefen", async () => {
  const issue = await einzigesIssueNachPush([{ mutanten: [OHNE_ERGEBNIS, ZWEITER_OHNE_ERGEBNIS] }, { mutanten: [FRIST] }]);
  pruefeMutantenzeile(issue.body, "- Mutation 1/2: 2 Fehler ohne Ergebnis");
  assert.deepEqual(mutantenzeilen(issue.body), []);
});

test("Drei Fehler an derselben Stelle, auch aus verschiedenen Teilen des Laufs, stehen im Issue in einer Zeile mit je ursprünglichem Code, geändertem Code und Ergebnis", async () => {
  const issue = await einzigesIssueNachPush([
    { mutanten: [
      { schluessel: "src/anrufe/frist.ts:12/3", mutation: "LogicalOperator: a && b", original: "a || b", ersatz: "a && b", ergebnis: "überlebt", unbemerkt: true },
      { schluessel: "src/anrufe/frist.ts:12/4", mutation: "ConditionalExpression: true", original: "a || b", ersatz: "true", ergebnis: "überlebt", unbemerkt: true },
    ] },
    { mutanten: [{ schluessel: "src/anrufe/frist.ts:12/5", mutation: "ConditionalExpression: false", original: "b", ersatz: "false", ergebnis: "nicht zu Ende geprüft, 159 von 872 Tests", unbemerkt: true }] },
  ]);
  assert.deepEqual(mutantenzeilen(issue.body), [
    "- `src/anrufe/frist.ts:12`: `a || b` → `a && b` (überlebt); `a || b` → `true` (überlebt); `b` → `false` (nicht zu Ende geprüft, 159 von 872 Tests)",
  ]);
});

test("Das Issue ordnet die Stellen nach Datei und dann nach Zeilennummer, Zeile 9 steht vor Zeile 12", async () => {
  const issue = await einzigesIssueNachPush([
    { mutanten: [ZWEITER_UEBERLEBT, UEBERLEBT] },
    { mutanten: [{ schluessel: "src/anrufe/frist.ts:9/1", mutation: "BooleanLiteral: true", original: "false", ersatz: "true", ergebnis: "überlebt", unbemerkt: true }] },
  ]);
  assert.deepEqual(mutantenzeilen(issue.body), [
    "- `src/anrufe/frist.ts:9`: `false` → `true` (überlebt)",
    "- `src/anrufe/frist.ts:12`: `a || b` → `a && b` (überlebt)",
    "- `src/billing/decke.ts:40`: `a + b` → `a - b` (überlebt)",
  ]);
});

const ZWEITER_FEHLER_IN_ZEILE_12 = { schluessel: "src/anrufe/frist.ts:12/4", mutation: "ConditionalExpression: true", original: "a || b", ersatz: "true", ergebnis: "überlebt", unbemerkt: true };
const DREI_STELLEN = "Kurz: In den geänderten Zeilen von #101 blieben an 3 Stellen absichtlich eingebaute Fehler unbemerkt, kein gelaufener Test wurde rot.";
const EINE_STELLE = "Kurz: In den geänderten Zeilen von #101 blieben an 1 Stelle absichtlich eingebaute Fehler unbemerkt, kein gelaufener Test wurde rot.";
const AUSGEFALLEN = "Kurz: Die Mutationsprüfung von #101 ist ganz oder teilweise ausgefallen.";
const ERSTE_SAETZE = [
  ["zählt drei Stellen mit unbemerkten Fehlern", [{ mutanten: [UEBERLEBT, TEILWEISE] }, { mutanten: [ZWEITER_UEBERLEBT] }], DREI_STELLEN],
  ["zählt zwei unbemerkte Fehler in derselben Zeile als eine Stelle", [{ mutanten: [UEBERLEBT] }, { mutanten: [ZWEITER_FEHLER_IN_ZEILE_12] }], EINE_STELLE],
  ["zählt eine Stelle nicht mit, an der nur die Frist ablief", [{ mutanten: [UEBERLEBT, FRIST] }], EINE_STELLE],
  ["zählt nur die Stellen, wenn daneben ein Teil ausfiel", [{ mutanten: [UEBERLEBT] }, { ohneTabelle: true, conclusion: "failure" }], EINE_STELLE],
  ["nennt nur den Ausfall, wenn ein Teil ausfiel und sonst nur eine Frist ablief", [{ ohneTabelle: true, conclusion: "failure" }, { mutanten: [FRIST] }], AUSGEFALLEN],
  ["nennt nur den Ausfall, wenn Fehler nur ohne Ergebnis blieben", [{ mutanten: [OHNE_ERGEBNIS] }], AUSGEFALLEN],
];

for (const [name, teile, erwartet] of ERSTE_SAETZE) {
  test(`Der erste Satz des Issues ${name}`, async () => {
    const issue = await einzigesIssueNachPush(teile);
    assert.equal(issue.body.split("\n")[0], erwartet);
  });
}

const NUR_AUSFAELLE = [
  ["ein Teil abstürzte", [{ ohneTabelle: true, conclusion: "failure" }, { mutanten: [GETOETET] }]],
  ["Fehler ohne Ergebnis blieben", [{ mutanten: [OHNE_ERGEBNIS] }]],
];

for (const [name, teile] of NUR_AUSFAELLE) {
  test(`Meldet das Issue nur, dass ${name}, verlangt der Auftrag die Ursache des Ausfalls statt der Suche nach ungeschütztem Verhalten`, async () => {
    const issue = await einzigesIssueNachPush(teile);
    pruefeAuftrag(issue.body, AUFTRAG_AUSFALL, AUFTRAG_VERHALTEN);
  });
}

const KEIN_ISSUE = [
  ["nur Fristen abgelaufen sind, obwohl die Mutationsjobs rot sind", [{ mutanten: [FRIST, GETOETET] }, { mutanten: [FRIST] }]],
  ["alle Mutanten getötet", [{ mutanten: [GETOETET] }, { mutanten: [GETOETET] }]],
  ["PR ohne Mutanten (leerer Lauf)", [{ mutanten: [] }]],
];

for (const [name, teile] of KEIN_ISSUE) {
  test(`Kein Issue, wenn ${name}`, async () => {
    const w = welt();
    w.gemergterPr({ nummer: 101, kopf: "a1" });
    w.vergleiche["c0...a1"] = ["a1"];
    w.prLauf({ id: 201, kopf: "a1", minute: 1, teile });
    const github = fakeGithub(w);
    await auswerten(github, pushUmgebung("c0", "a1"));
    assert.deepEqual(github.gesendet, []);
  });
}

test("Ein PR mit anderer Basis als master bekommt im Push-Fall kein Issue", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 103, kopf: "d1", basis: "neben" });
  w.vergleiche["c0...d1"] = ["d1"];
  w.prLauf({ id: 203, kopf: "d1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
  const github = fakeGithub(w);
  await auswerten(github, pushUmgebung("c0", "d1"));
  assert.deepEqual(github.gesendet, []);
});

test("PR-Lauf nach seinen Mutationsjobs: gemergter PR mit Überlebenden bekommt sein Issue", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }], eigenerJob: { status: "in_progress", conclusion: null } });
  const github = fakeGithub(w);
  await auswerten(github, prUmgebung(101, 201));
  const [issue, ...weitere] = angelegt(github);
  assert.equal(weitere.length, 0);
  assert.equal(issue.title, "Mutation nach dem Merge: #101");
  pruefeMutantenzeile(issue.body, UEBERLEBT_ZEILE);
});

test("PR-Lauf eines nicht gemergten PRs legt nie ein Issue an", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1", gemergt: false });
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }], eigenerJob: { status: "in_progress", conclusion: null } });
  const github = fakeGithub(w);
  await auswerten(github, prUmgebung(101, 201));
  assert.deepEqual(github.gesendet, []);
});

test("PR-Lauf, der nicht der letzte Lauf auf dem Kopf-Commit ist, tut nichts", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }], eigenerJob: { status: "in_progress", conclusion: null } });
  w.prLauf({ id: 202, kopf: "a1", minute: 7, teile: [{ mutanten: [UEBERLEBT] }], eigenerJob: { status: "queued", conclusion: null } });
  const github = fakeGithub(w);
  await auswerten(github, prUmgebung(101, 201));
  assert.deepEqual(github.gesendet, []);
});

test("Ein Fehler bei einem PR bricht die anderen PRs des Pushs nicht ab, macht den Lauf aber rot", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.gemergterPr({ nummer: 102, kopf: "b1" });
  w.vergleiche["c0...b1"] = ["a1", "b1"];
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
  w.prLauf({ id: 202, kopf: "b1", minute: 2, teile: [{ mutanten: [ZWEITER_UEBERLEBT] }] });
  w.kaputt.add("a1");
  const github = fakeGithub(w);
  const vorher = process.exitCode;
  let abgebrochen = false;
  try {
    await auswerten(github, pushUmgebung("c0", "b1"));
  } catch (fehler) {
    if (fehler instanceof assert.AssertionError) throw fehler;
    abgebrochen = true;
  }
  const rot = abgebrochen || (process.exitCode !== undefined && process.exitCode !== 0);
  process.exitCode = vorher;
  assert.deepEqual(angelegt(github).map(({ title }) => title), ["Mutation nach dem Merge: #102"], "PR 102 bekommt sein Issue trotz Fehler bei PR 101");
  assert.ok(rot, "Der Fehler bei PR 101 macht den Lauf am Ende rot");
});

function ohneLeerraum(wert) {
  return String(wert).replaceAll(/\s+/g, "");
}

function startet(github, needs = {}) {
  const bedingung = String(JOB.if ?? "true").trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  const js = bedingung.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
  const funktionen = { always: () => true, success: () => false, failure: () => true, cancelled: () => false };
  return Boolean(new Function("github", "needs", "inputs", ...Object.keys(funktionen), `return ${js};`)(github, needs, HERMES_EINGABEN, ...Object.values(funktionen)));
}

const EREIGNISSE = [
  ["push auf master", { event_name: "push", ref: "refs/heads/master", event: {} }, true],
  ["pull_request opened", { event_name: "pull_request", event: { action: "opened" } }, true],
  ["pull_request synchronize", { event_name: "pull_request", event: { action: "synchronize" } }, true],
  ["pull_request reopened", { event_name: "pull_request", event: { action: "reopened" } }, true],
  ["merge_group", { event_name: "merge_group", event: { action: "checks_requested" } }, false],
  ["schedule", { event_name: "schedule", ref: "refs/heads/master", event: { schedule: "41 3 * * *" } }, false],
];

test("CI: Job Mutation nach dem Merge läuft bei push und pull_request auch nach roten Mutationsjobs, nie bei merge_group und schedule", () => {
  assert.ok(JOB, "Job mutation-nach-merge fehlt in ci.yml");
  assert.equal(JOB.name, "Mutation nach dem Merge");
  assert.deepEqual([JOB.needs].flat().sort(), ["mutanten", "mutation"]);
  const rot = { mutanten: { result: "failure" }, mutation: { result: "failure" } };
  const ausgelassen = { mutanten: { result: "success" }, mutation: { result: "skipped" } };
  for (const [name, github, erwartet] of EREIGNISSE) {
    assert.equal(startet(github, rot), erwartet, `bei ${name} mit roten Mutationsjobs`);
    assert.equal(startet(github, ausgelassen), erwartet, `bei ${name} mit ausgelassener Mutation`);
  }
});

test("CI: Job Mutation nach dem Merge hat genau contents, actions, pull-requests lesend und issues schreibend", () => {
  assert.ok(JOB, "Job mutation-nach-merge fehlt in ci.yml");
  assert.deepEqual(JOB.permissions, { contents: "read", actions: "read", "pull-requests": "read", issues: "write" });
});

test("CI: Job Mutation nach dem Merge steht nicht in needs von ci", () => {
  assert.ok(JOB, "Job mutation-nach-merge fehlt in ci.yml");
  const { ci } = parse(CI).jobs;
  const pflicht = [ci.needs].flat();
  assert.ok(!pflicht.includes("mutation-nach-merge"), "Der Pflicht-Check CI wartet nicht auf das Issue nach dem Merge");
});

test("CI: Job Mutation nach dem Merge ruft den Modus mit GITHUB_TOKEN und before/after des Pushs auf, ohne andere Geheimnisse und ohne gespeicherte Zugangsdaten", () => {
  assert.ok(JOB, "Job mutation-nach-merge fehlt in ci.yml");
  const schritte = JOB.steps ?? [];
  const aufruf = schritte.find(({ run }) => /node tools\/ci-issues\.mjs --mutation-nach-merge\b/.test(run ?? ""));
  assert.ok(aufruf, "Schritt mit node tools/ci-issues.mjs --mutation-nach-merge fehlt");
  const eintraege = Object.entries(aufruf.env ?? {});
  const umgebung = Object.fromEntries(eintraege.map(([name, wert]) => [name, ohneLeerraum(wert)]));
  assert.match(umgebung.GITHUB_TOKEN ?? "", /^\$\{\{(secrets\.GITHUB_TOKEN|github\.token)\}\}$/);
  assert.equal(umgebung.PUSH_VORHER, "${{github.event.before}}");
  assert.equal(umgebung.PUSH_NACHHER, "${{github.event.after}}");
  assert.equal(umgebung.PR_NUMMER, "${{github.event.pull_request.number}}");
  const geheimnisse = [...JSON.stringify(JOB).matchAll(/secrets\.([A-Za-z_]+)/g)].map(([, name]) => name);
  assert.ok(geheimnisse.every((name) => name === "GITHUB_TOKEN"), `nur GITHUB_TOKEN, nicht ${geheimnisse.join(", ")}`);
  for (const schritt of schritte.filter(({ uses }) => /^actions\/checkout@/.test(uses ?? ""))) assert.equal(schritt.with?.["persist-credentials"], false, "Checkout ohne Zugangsdaten");
});
