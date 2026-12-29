import assert from "node:assert/strict";
import { test } from "node:test";

import { ladeCiIssues } from "../helpers/ci-issues-laden.mjs";
import { ROTE_TESTS, fakeGithub as fakeWackelGithub, issue as wackelIssue, neulauf } from "../helpers/wackel-github.js";

const { wacklerAuswerten, wacklerErfassen } = await ladeCiIssues();

const LAUF_LINK = "https://github.com/sundartha/hermes/actions/runs/900/attempts/2";
const ALTER_LINK = "https://github.com/sundartha/hermes/actions/runs/900/attempts/1";

const LOG = [
  "2026-11-20T10:00:00.1234567Z # Subtest: /home/runner/work/hermes/hermes/test/anmeldung/sitzung.test.js",
  "2026-11-20T10:00:00.1234567Z     ok 1 - laeuft",
  "2026-11-20T10:00:00.1234567Z     not ok 2 - Sitzung verfaellt nach Ablauf",
  "2026-11-20T10:00:00.1234567Z       ---",
  "2026-11-20T10:00:00.1234567Z not ok 1 - /home/runner/work/hermes/hermes/test/anmeldung/sitzung.test.js",
].join("\n");

const TITEL = "Wackelig: test/anmeldung/sitzung.test.js";

function versuch(jobs, nummer = 1) {
  return { versuch: nummer, laufLink: ALTER_LINK, jobs };
}

function auswerten(eingabe) {
  return wacklerAuswerten({ versuche: [], logs: {}, offeneIssues: [], laufLink: LAUF_LINK, ...eingabe });
}

function gemeldet(ergebnis) {
  return ergebnis.map(({ anlegen }) => [anlegen.title, anlegen.body.split("\n").filter((zeile) => zeile.startsWith("- "))]);
}

const ROTER_JOB = { id: 11, name: "Tests 3/12", conclusion: "failure" };

test("Roter Vorversuch mit lesbarem Testnamen ergibt ein Anlegen mit Titel, Label und Lauf-Link", () => {
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: LOG } });
  assert.equal(ergebnis.length, 1);
  assert.equal(ergebnis[0].anlegen.title, TITEL);
  assert.deepEqual(ergebnis[0].anlegen.labels, ["wackelig"]);
  assert.match(ergebnis[0].anlegen.body, /Neulauf-Wackler Nr\. 1: https:\/\/github\.com\/sundartha\/hermes\/actions\/runs\/900\/attempts\/2/);
});

test("Mehrere rote Versuche mit demselben Test ergeben nur ein Anlegen", () => {
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB], 1), versuch([{ ...ROTER_JOB, id: 12 }], 2)], logs: { 11: LOG, 12: LOG } });
  assert.deepEqual(gemeldet(ergebnis), [[TITEL, ["- `Sitzung verfaellt nach Ablauf`"]]]);
});

test("Ein offenes Issue mit gleichem Titel wird kommentiert und hochgezaehlt statt neu angelegt", () => {
  const ergebnis = auswerten({
    versuche: [versuch([ROTER_JOB])],
    logs: { 11: LOG },
    offeneIssues: [{ number: 42, title: TITEL, laeufe: 3 }, { number: 43, title: "Wackelig: anderes", laeufe: 9 }],
  });
  assert.equal(ergebnis.length, 1);
  assert.equal(ergebnis[0].anlegen, undefined);
  assert.equal(ergebnis[0].kommentieren.nummer, 42);
  assert.equal(ergebnis[0].kommentieren.body, `Neulauf-Wackler Nr. 5: ${LAUF_LINK}${ROTE_TESTS}`);
});

const KEINE_AKTION = [
  ["kein frueherer Versuch", []],
  ["Vorversuch ohne roten Job", [versuch([{ id: 11, name: "Tests 3/12", conclusion: "success" }])]],
  ["Vorversuch abgebrochen", [versuch([{ id: 11, name: "Tests 3/12", conclusion: "cancelled" }])]],
  ["nur der Sammel-Job CI war rot", [versuch([{ id: 11, name: "CI", conclusion: "failure" }])]],
];

for (const [name, versuche] of KEINE_AKTION) {
  test(`Keine Aktion bei ${name}`, () => {
    assert.deepEqual(auswerten({ versuche, logs: { 11: LOG } }), []);
  });
}

test("Ohne lesbaren Testnamen steht der Jobname im Titel", () => {
  const ergebnis = auswerten({ versuche: [versuch([{ id: 11, name: "Prüfungen", conclusion: "failure" }])], logs: { 11: "Fehler ohne TAP\n" } });
  assert.deepEqual(ergebnis, [{ anlegen: { title: "Wackelig: Prüfungen", labels: ["wackelig"], body: `Neulauf-Wackler Nr. 1: ${LAUF_LINK}` } }]);
});

test("Fallen zwei Tests einer Datei um, entsteht ein Issue mit der Datei im Titel und beiden Tests im Text", () => {
  const log = `${LOG}\n2026-11-20T10:00:00.1234567Z     not ok 3 - zweiter Test # Fehler`;
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: log } });
  assert.equal(ergebnis.length, 1, "ein Issue je Testdatei");
  assert.equal(ergebnis[0].anlegen.title, "Wackelig: test/anmeldung/sitzung.test.js");
  assert.equal(
    ergebnis[0].anlegen.body,
    `Neulauf-Wackler Nr. 1: ${LAUF_LINK}\n\nRote Tests laut Protokoll:\n- \`Sitzung verfaellt nach Ablauf\`\n- \`zweiter Test\``,
  );
});

test("Fallen in zwei Jobs verschiedene Tests derselben Datei um, stehen beide in einem Issue", () => {
  const zweiterJob = { id: 12, name: "Tests 4/12", conclusion: "failure" };
  const zweiterLog = LOG.replace("Sitzung verfaellt nach Ablauf", "zweiter Test");
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB, zweiterJob])], logs: { 11: LOG, 12: zweiterLog } });
  assert.deepEqual(gemeldet(ergebnis), [["Wackelig: test/anmeldung/sitzung.test.js", ["- `Sitzung verfaellt nach Ablauf`", "- `zweiter Test`"]]]);
});

test("Ein @name in einem Testnamen steht im Issue als Code und benachrichtigt niemanden, auch neben Backticks", () => {
  const log = LOG.replace("Sitzung verfaellt nach Ablauf", "zeigt `Hallo` an @beispiel");
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: log } });
  assert.deepEqual(gemeldet(ergebnis), [["Wackelig: test/anmeldung/sitzung.test.js", ["- `` zeigt `Hallo` an @beispiel ``"]]]);
});

function fakeGithub({ offene = [], kommentare = {} } = {}) {
  const gesendet = [];
  return {
    gesendet,
    lesen: async (pfad) => {
      assert.match(pfad, /^\/actions\/runs\/900\/attempts\/1\/jobs\?per_page=100$/);
      return { jobs: [ROTER_JOB, { id: 12, name: "Web-Tests", conclusion: "success" }, { id: 13, name: "CI", conclusion: "failure" }] };
    },
    alleSeiten: async (pfad) => {
      if (pfad === "/issues?state=open&labels=wackelig") return offene;
      return kommentare[pfad] ?? [];
    },
    log: async (id) => {
      assert.equal(id, 11);
      return LOG;
    },
    senden: async (pfad, methode, koerper) => {
      gesendet.push({ pfad, methode, koerper });
      return {};
    },
  };
}

const UMGEBUNG = { GITHUB_RUN_ID: "900", GITHUB_RUN_ATTEMPT: "2", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "sundartha/hermes" };

test("Simulierter Neulauf-Wackler legt ueber die API genau ein Issue an", async () => {
  const github = fakeGithub();
  await wacklerErfassen(github, UMGEBUNG);
  assert.equal(github.gesendet.length, 1);
  const [anfrage] = github.gesendet;
  const { title, labels, body } = anfrage.koerper;
  assert.equal(anfrage.pfad, "/issues");
  assert.equal(anfrage.methode, "POST");
  assert.equal(title, TITEL);
  assert.deepEqual(labels, ["wackelig"]);
  assert.match(body, new RegExp(LAUF_LINK));
});

test("Simulierter zweiter Neulauf-Wackler kommentiert das offene Issue mit hochgezaehltem Zaehler", async () => {
  const kommentare = { "/issues/42/comments": [{ body: "Neulauf-Wackler Nr. 2: x" }, { body: "Kommentar von Hand" }] };
  const github = fakeGithub({ offene: [{ number: 42, title: TITEL }], kommentare });
  await wacklerErfassen(github, UMGEBUNG);
  assert.equal(github.gesendet.length, 1);
  const [anfrage] = github.gesendet;
  assert.equal(anfrage.pfad, "/issues/42/comments");
  assert.equal(anfrage.methode, "POST");
  assert.equal(anfrage.koerper.body, `Neulauf-Wackler Nr. 3: ${LAUF_LINK}${ROTE_TESTS}`);
});

test("Bei Versuch 3 werden Versuch 1 und 2 gelesen", async () => {
  const gelesen = [];
  const github = fakeGithub();
  github.lesen = async (pfad) => {
    gelesen.push(pfad);
    return { jobs: [] };
  };
  await wacklerErfassen(github, { ...UMGEBUNG, GITHUB_RUN_ATTEMPT: "3" });
  assert.deepEqual(gelesen, ["/actions/runs/900/attempts/1/jobs?per_page=100", "/actions/runs/900/attempts/2/jobs?per_page=100"]);
});

test("Zeilenende CRLF und Web-Testdatei werden gelesen", () => {
  const log = "2026-11-20T10:00:00.1Z # Subtest: /w/hermes/apps/web/test/seite.test.js\r\n2026-11-20T10:00:00.1Z     not ok 1 - rendert\r\n";
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: log } });
  assert.deepEqual(gemeldet(ergebnis), [["Wackelig: apps/web/test/seite.test.js", ["- `rendert`"]]]);
});

test("Roter Test ohne vorherige Testdatei steht mit Jobname im Titel", () => {
  const log = "2026-11-20T10:00:00.1Z     not ok 1 - rendert\n";
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: log } });
  assert.deepEqual(ergebnis, [{ anlegen: { title: "Wackelig: Tests 3/12 › rendert", labels: ["wackelig"], body: `Neulauf-Wackler Nr. 1: ${LAUF_LINK}` } }]);
});

test("Beim ersten Versuch wird nichts gelesen und nichts gesendet", async () => {
  const github = fakeGithub();
  github.lesen = async () => assert.fail("kein Lesen");
  await wacklerErfassen(github, { ...UMGEBUNG, GITHUB_RUN_ATTEMPT: "1" });
  assert.equal(github.gesendet.length, 0);
});

const SPEC_LOG = [
  "2026-11-20T10:00:00.1234567Z   ✔ laeuft (1.2ms)",
  "2026-11-20T10:00:00.1234567Z   ✗ Sitzung verfaellt (nach Ablauf) (/home/runner/work/hermes/hermes/test/anmeldung/sitzung.test.js:336:1)",
  "2026-11-20T10:00:00.1234567Z   ✗ rendert (/home/runner/work/hermes/hermes/apps/web/test/seite.test.js:12:5)",
].join("\n");

test("Fallen Tests aus zwei Dateien um, entsteht je Datei ein Issue nur mit ihren eigenen Tests", () => {
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: SPEC_LOG } });
  assert.deepEqual(gemeldet(ergebnis), [
    ["Wackelig: test/anmeldung/sitzung.test.js", ["- `Sitzung verfaellt (nach Ablauf)`"]],
    ["Wackelig: apps/web/test/seite.test.js", ["- `rendert`"]],
  ]);
});

test("Derselbe Test in zwei Shards ergibt genau ein Anlegen", () => {
  const zweiter = { id: 12, name: "Tests 4/12", conclusion: "failure" };
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB, zweiter])], logs: { 11: SPEC_LOG, 12: SPEC_LOG } });
  assert.deepEqual(gemeldet(ergebnis), [
    ["Wackelig: test/anmeldung/sitzung.test.js", ["- `Sitzung verfaellt (nach Ablauf)`"]],
    ["Wackelig: apps/web/test/seite.test.js", ["- `rendert`"]],
  ]);
});

test("Offenes Issue zum Spec-Titel wird hochgezaehlt", () => {
  const titel = "Wackelig: apps/web/test/seite.test.js";
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: SPEC_LOG }, offeneIssues: [{ number: 7, title: titel, laeufe: 1 }] });
  assert.deepEqual(ergebnis[1], { kommentieren: { nummer: 7, body: `Neulauf-Wackler Nr. 3: ${LAUF_LINK}\n\nRote Tests laut Protokoll:\n- \`rendert\`` } });
});

test("Basis-rot-Zeile im Mutationsjob ergibt das Issue der Testdatei mit dem Hinweis auf die Mutationsprüfung", () => {
  const log = "2026-11-20T10:00:00.1Z Basis rot: test/anmeldung/sitzung.test.js war bei 14/14 zweimal ohne Mutant rot und ist fuer den Rest des Jobs ausgeschlossen\n";
  const ergebnis = auswerten({ versuche: [versuch([{ id: 14, name: "Mutation 14/14", conclusion: "failure" }])], logs: { 14: log } });
  assert.deepEqual(gemeldet(ergebnis), [["Wackelig: test/anmeldung/sitzung.test.js", ["- `Mutation: ohne eingebauten Fehler rot`"]]]);
});

test("Fällt eine Datei im Testjob und in der Mutationsprüfung um, steht beides in einem Issue", () => {
  const mutation = "2026-11-20T10:00:00.1Z Basis rot: test/anmeldung/sitzung.test.js war bei 14/14 zweimal ohne Mutant rot\n";
  const jobs = [ROTER_JOB, { id: 14, name: "Mutation 14/14", conclusion: "failure" }];
  const ergebnis = auswerten({ versuche: [versuch(jobs)], logs: { 11: LOG, 14: mutation } });
  assert.deepEqual(gemeldet(ergebnis), [["Wackelig: test/anmeldung/sitzung.test.js", ["- `Sitzung verfaellt nach Ablauf`", "- `Mutation: ohne eingebauten Fehler rot`"]]]);
});

const TAP_ZEIT = "2026-11-20T10:00:00.1234567Z ";
const TAP_DATEI = `${TAP_ZEIT}# Subtest: /w/hermes/test/a/b.test.js`;

function tapLog(...zeilen) {
  return [TAP_DATEI, ...zeilen].map((zeile) => (zeile.startsWith(TAP_ZEIT) ? zeile : `${TAP_ZEIT}${zeile}`)).join("\n");
}

const ELTERN_FAELLE = [
  ["Eltern nach dem Kind", ["    not ok 1 - Kind", "  not ok 1 - Eltern"], ["- `Kind`"]],
  ["zwei unverwandte rote Tests auf gleicher Ebene", ["    not ok 1 - Eins", "    not ok 2 - Zwei"], ["- `Eins`", "- `Zwei`"]],
  ["drei Ebenen", ["      not ok 1 - Kind", "    not ok 1 - Eltern", "  not ok 1 - Grosseltern"], ["- `Kind`"]],
  [
    "zwei Gruppen nacheinander",
    ["    not ok 1 - Kind A", "  not ok 1 - Gruppe A", "    not ok 1 - Kind B", "  not ok 2 - Gruppe B"],
    ["- `Kind A`", "- `Kind B`"],
  ],
];

for (const [name, zeilen, erwartet] of ELTERN_FAELLE) {
  test(`Rote Eltern-Tests stehen nicht im Issue: ${name}`, () => {
    const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: tapLog(...zeilen) } });
    assert.deepEqual(gemeldet(ergebnis), [["Wackelig: test/a/b.test.js", erwartet]]);
  });
}

test("Die Eltern-Erkennung gilt je Testdatei", () => {
  const log = tapLog("    not ok 1 - Kind", "# Subtest: /w/hermes/test/c/d.test.js", "  not ok 1 - Einzeln");
  const ergebnis = auswerten({ versuche: [versuch([ROTER_JOB])], logs: { 11: log } });
  assert.deepEqual(gemeldet(ergebnis), [["Wackelig: test/a/b.test.js", ["- `Kind`"]], ["Wackelig: test/c/d.test.js", ["- `Einzeln`"]]]);
});

const NOT_OK_LOG = `${LOG}\n`;
const PR_TEXT_JOBS = [
  ["Rotprobe mit not-ok-Zeilen", { id: 11, name: "Rotprobe", conclusion: "failure" }],
  ["Wiederholung 3/10 mit not-ok-Zeilen", { id: 11, name: "Wiederholung 3/10", conclusion: "failure" }],
  ["Mutation 3/14 mit not-ok-Zeilen", { id: 11, name: "Mutation 3/14", conclusion: "failure" }],
  ["Mutation 12/20 ohne Basis-rot-Zeile", { id: 11, name: "Mutation 12/20", conclusion: "failure" }],
];

for (const [name, job] of PR_TEXT_JOBS) {
  test(`Keine Aktion bei rotem Vorversuch nur im Job ${name}`, () => {
    assert.deepEqual(auswerten({ versuche: [versuch([job])], logs: { 11: NOT_OK_LOG } }), []);
  });
}

test("Rotprobe zaehlt nicht mit, auch wenn daneben ein Testjob rot war", () => {
  const jobs = [{ id: 11, name: "Rotprobe", conclusion: "failure" }, { id: 12, name: "Web-Tests", conclusion: "failure" }];
  const ergebnis = auswerten({ versuche: [versuch(jobs)], logs: { 11: NOT_OK_LOG, 12: "Fehler ohne TAP\n" } });
  assert.deepEqual(ergebnis.map(({ anlegen }) => anlegen.title), ["Wackelig: Web-Tests"]);
});

test("Ein Job, dessen Name nur mit Rotprobe oder Mutation beginnt, wird weiter gewertet", () => {
  const jobs = [{ id: 11, name: "Rotprobe extra", conclusion: "failure" }, { id: 12, name: "Mutation 1/2 x", conclusion: "failure" }];
  const ergebnis = auswerten({ versuche: [versuch(jobs)], logs: { 11: "x\n", 12: "y\n" } });
  assert.deepEqual(ergebnis.map(({ anlegen }) => anlegen.title), ["Wackelig: Rotprobe extra", "Wackelig: Mutation 1/2 x"]);
});

test("Ein Job Wiederholung extra wird weiter gewertet", () => {
  const jobs = [{ id: 11, name: "Wiederholung extra", conclusion: "failure" }];
  const ergebnis = auswerten({ versuche: [versuch(jobs)], logs: { 11: "x\n" } });
  assert.deepEqual(ergebnis.map(({ anlegen }) => anlegen.title), ["Wackelig: Wiederholung extra"], "Nur Wiederholung <Nummer>/<Zahl> ist ausgenommen");
});

test("Tests n/12 mit not-ok-Zeilen bleibt Wackler-Quelle", () => {
  const ergebnis = auswerten({ versuche: [versuch([{ id: 11, name: "Tests 12/12", conclusion: "failure" }])], logs: { 11: NOT_OK_LOG } });
  assert.deepEqual(ergebnis.map(({ anlegen }) => anlegen.title), [TITEL]);
});

test("Basis-rot-Zeile mit Zeitstempel und CRLF ergibt in Mutations- und Testjob dasselbe Issue", () => {
  const log = "2026-11-20T10:00:00.1Z Basis rot: test/anmeldung/sitzung.test.js war bei 14/14 zweimal ohne Mutant rot\r\n";
  const issues = (job) => gemeldet(auswerten({ versuche: [versuch([job])], logs: { [job.id]: log } }));
  const erwartet = [["Wackelig: test/anmeldung/sitzung.test.js", ["- `Mutation: ohne eingebauten Fehler rot`"]]];
  assert.deepEqual(issues({ id: 14, name: "Mutation 14/14", conclusion: "failure" }), erwartet);
  assert.deepEqual(issues({ id: 11, name: "Tests 3/12", conclusion: "failure" }), erwartet);
});

async function wacklerMitAbgeschlossenen(daten) {
  const github = fakeWackelGithub(daten);
  await wacklerErfassen(github, UMGEBUNG);
  return github.gesendet;
}

test("Offenes und geschlossenes Issue zum selben Titel: nur das offene wird kommentiert, auch wenn es von Hand stammt", async () => {
  const issues = [wackelIssue({ number: 42, state: "closed", state_reason: "completed" }), wackelIssue({ number: 50, autor: "jonas986" })];
  const gesendet = await wacklerMitAbgeschlossenen({ issues, kommentare: { 42: [neulauf(1, 400), neulauf(2, 300)], 50: [neulauf(1, 20)] } });
  assert.deepEqual(gesendet.map(({ pfad, methode, koerper }) => [pfad, methode, koerper.body]), [["/issues/50/comments", "POST", `Neulauf-Wackler Nr. 3: ${LAUF_LINK}${ROTE_TESTS}`]], "nichts wird wiedereroeffnet");
});

for (const autor of ["sundartha-agent[bot]", "jonas986"]) {
  test(`Nur ein geschlossenes Issue von ${autor} zum selben Titel: neues Issue wie heute, das alte bleibt unberuehrt`, async () => {
    const gesendet = await wacklerMitAbgeschlossenen({ issues: [wackelIssue({ number: 42, autor, state: "closed", state_reason: "completed" })], kommentare: { 42: [neulauf(1, 400)] } });
    assert.deepEqual(gesendet, [{ pfad: "/issues", methode: "POST", koerper: { title: TITEL, labels: ["wackelig"], body: `Neulauf-Wackler Nr. 1: ${LAUF_LINK}${ROTE_TESTS}` } }], "fremde Issues werden weder wiedereroeffnet noch kommentiert");
  });
}
