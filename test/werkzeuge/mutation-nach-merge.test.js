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

const UEBERLEBT = { schluessel: "src/anrufe/frist.ts:12/3", mutation: "ConditionalExpression: false", ergebnis: "überlebt" };
const FRIST = { schluessel: "src/anrufe/frist.ts:20/4", mutation: "EqualityOperator: a >= b", ergebnis: "nicht geprüft (Frist)" };
const OHNE_ERGEBNIS = { schluessel: "src/nummern/binden.ts:7/5", mutation: "BooleanLiteral: true", ergebnis: "ohne Ergebnis" };
const GETOETET = { schluessel: "src/anrufe/frist.ts:14/6", mutation: "BlockStatement: {}", ergebnis: "getötet", test: "test/anrufe/frist.test.js (4 s, 2 Läufe)" };
const ZWEITER_UEBERLEBT = { schluessel: "src/billing/decke.ts:40/1", mutation: "ArithmeticOperator: a - b", ergebnis: "überlebt" };
const ALTER_UEBERLEBT = { schluessel: "src/anrufe/frist.ts:99/9", mutation: "StringLiteral: \"\"", ergebnis: "überlebt" };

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

  gemergterPr({ nummer, kopf, commits = [kopf], gemergt = true, basis = "master" }) {
    this.prs[nummer] = { number: nummer, state: "closed", merged_at: gemergt ? "2026-12-10T12:00:00Z" : null, base: { ref: basis }, head: { sha: kopf }, html_url: `${SERVER}/${REPO}/pull/${nummer}` };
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
      const { mutanten = [], status = "completed", ohneTabelle = false } = teil;
      const lebend = mutanten.some(({ ergebnis }) => ergebnis !== "getötet");
      const conclusion = teil.conclusion ?? (status === "completed" ? (lebend ? "failure" : "success") : null);
      jobs.push({ id: jobId, name: `Mutation ${index + 1}/${teile.length}`, status, conclusion });
      this.logs[jobId] = ohneTabelle ? `${ZEIT}npx stryker run\n${ZEIT}Error: Stryker ist abgestuerzt\n` : mutationsLog(mutanten, index + 1, teile.length);
    });
    this.jobs[id] = jobs;
  }

  issueAnlegen({ title, labels = [], body = "" }) {
    const number = Math.max(900, ...this.issues.map((eintrag) => eintrag.number)) + 1;
    const neu = { number, title, body, state: "open", state_reason: null, user: { login: BOT }, labels: labels.map((name) => ({ name })), created_at: "2026-12-10T13:00:00Z" };
    this.issues.push(neu);
    return neu;
  }

  issueAendern(nummer, koerper) {
    Object.assign(this.issues.find(({ number }) => number === nummer), koerper);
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
  return w.issues.filter((eintrag) => passtZuAbfrage(eintrag, abfrage)).map((eintrag) => structuredClone(eintrag));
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
  throw new Error(`unerwartete Anfrage ${pfad}`);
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
      const issueTreffer = /^\/issues\/(\d+)$/.exec(pfad);
      if (issueTreffer && methode === "PATCH") {
        w.issueAendern(Number(issueTreffer[1]), koerper);
        return {};
      }
      if (/^\/issues\/\d+\/comments$/.test(pfad) && methode === "POST") return { id: 1 };
      throw new Error(`unerwartetes Senden ${methode} ${pfad}`);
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

function zellen(zeile) {
  return zeile.split("|").map((zelle) => zelle.trim().replaceAll("`", "")).filter((zelle) => zelle !== "");
}

function zeileMit(body, inhalt) {
  return body.split("\n").find((zeile) => zeile.includes(inhalt));
}

function pruefeMutantenzeile(body, { schluessel, mutation, ergebnis }) {
  const zeile = zeileMit(body, schluessel);
  assert.ok(zeile, `Zeile für ${schluessel} fehlt im Issue`);
  const ort = schluessel.slice(0, schluessel.lastIndexOf("/"));
  const datei = ort.slice(0, ort.lastIndexOf(":"));
  const nummer = ort.slice(ort.lastIndexOf(":") + 1);
  for (const erwartet of [schluessel, datei, nummer, mutation, ergebnis]) assert.ok(zellen(zeile).includes(erwartet), `Spalte „${erwartet}“ fehlt in „${zeile}“`);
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
  pruefeMutantenzeile(erstes.body, UEBERLEBT);
  pruefeMutantenzeile(zweites.body, ZWEITER_UEBERLEBT);
  assert.equal(zeileMit(erstes.body, ZWEITER_UEBERLEBT.schluessel), undefined, "Jedes Issue nennt nur die Mutanten seines PRs");
  assert.equal(zeileMit(erstes.body, GETOETET.schluessel), undefined, "Getötete Mutanten stehen nicht im Issue");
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
  assert.deepEqual([...issue.labels].sort(), ["archon", "bereich:tests"]);
  assert.match(issue.body.split("\n")[0], /^Kurz: \S/);
  assert.ok(issue.body.includes(`${SERVER}/${REPO}/pull/101`), "Link auf den PR fehlt");
  assert.ok(issue.body.includes(`${SERVER}/${REPO}/actions/runs/201`), "Link auf den Lauf fehlt");
  for (const mutant of [UEBERLEBT, FRIST, OHNE_ERGEBNIS]) pruefeMutantenzeile(issue.body, mutant);
  assert.equal(zeileMit(issue.body, "kein Ergebnis"), undefined, "Teile mit Ergebnistabelle sind nicht ohne Ergebnis");
  assert.match(issue.body, /Test/, "Auftrag: je Überlebendem einen Test schreiben, der ihn tötet");
  assert.match(issue.body, /harmlos/, "Auftrag: oder feststellen, dass er harmlos ist");
  assert.match(issue.body, /schließ/, "Auftrag: danach das Issue schließen");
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
  assert.ok(!gesendet.includes(FREMDTEXT_IM_LOG), "Nur Schlüssel, Mutation und Ergebnis kommen aus dem Log");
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
  ["offen mit archon", { state: "open", state_reason: null, labels: [{ name: "archon" }, { name: "bereich:tests" }] }],
  ["geschlossen ohne archon", { state: "closed", state_reason: "completed", labels: [] }],
  ["offen ohne archon", { state: "open", state_reason: null, labels: [{ name: "bereich:tests" }] }],
  ["offen ohne jedes Label", { state: "open", state_reason: null, labels: [] }],
];

for (const [name, zustand] of BESTEHENDE_ISSUES) {
  test(`Ein bestehendes Issue mit passendem Titel, ${name}, verhindert ein zweites`, async () => {
    const w = welt();
    w.gemergterPr({ nummer: 101, kopf: "a1" });
    w.vergleiche["c0...a1"] = ["a1"];
    w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }] });
    w.issues.push({ number: 950, title: "Mutation nach dem Merge: #101", user: { login: BOT }, created_at: "2026-12-10T12:30:00Z", ...zustand });
    const github = fakeGithub(w);
    await auswerten(github, pushUmgebung("c0", "a1"));
    assert.deepEqual(github.gesendet, [], "kein zweites Issue, kein Kommentar, keine Änderung");
  });
}

test("Ein Neustart des PR-Laufs nach dem Merge legt kein zweites Issue an, auch wenn archon abgenommen ist", async () => {
  const w = welt();
  w.gemergterPr({ nummer: 101, kopf: "a1" });
  w.prLauf({ id: 201, kopf: "a1", minute: 1, teile: [{ mutanten: [UEBERLEBT] }], eigenerJob: { status: "in_progress", conclusion: null } });
  w.issues.push({ number: 950, title: "Mutation nach dem Merge: #101", user: { login: BOT }, state: "open", state_reason: null, labels: [{ name: "bereich:tests" }], created_at: "2026-12-10T12:30:00Z" });
  const github = fakeGithub(w);
  await auswerten(github, prUmgebung(101, 201));
  assert.deepEqual(github.gesendet, []);
});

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
  pruefeMutantenzeile(issue.body, UEBERLEBT);
  assert.equal(zeileMit(issue.body, ALTER_UEBERLEBT.schluessel), undefined, "Mutanten älterer Läufe stehen nicht im Issue");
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
  assert.equal(github.gesendet.length, 1, "nur das Anlegen, kein Schließen und kein Kommentar");
  assert.equal(w.issues[0].state, "open");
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

const KEIN_ISSUE = [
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
  pruefeMutantenzeile(issue.body, UEBERLEBT);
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
