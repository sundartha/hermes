import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { sperrenMelden } from "../../tools/sperrliste-ablauf.mjs";
import { GITHUB_TOKEN_DER_UMGEBUNG } from "../gemeinsam/erfundene-geheimnisse.js";
import { BOT, fakeGithub, issue } from "../helpers/wackel-github.js";
import { ABGEBROCHEN, AUFRUF_EINGABEN, EREIGNISSE, GRUEN, ROT, bashSchritt, laufendeSchritte, laeuft, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const VORSPANN = new URL("./github-issues-vorspann.mjs", import.meta.url).href;
const JOB = workflow("wackler.yml").jobs["wackler-schliessen"];
const ISSUE_TITEL = "Abgelaufene Sperren in .github/dependabot.yml";
const START_LABEL = "archon";
const CODE_STELLEN = /`[^`]*`/g;
const SPERREN = `    ignore:
      # Grund: bricht den Build
      # Ablauf: 2027-05-09
      - dependency-name: "typescript"
      # Grund: passt erst mit Node 24
      # Ablauf: 2027-05-10
      - dependency-name: "@types/node"
      # Grund: Anbieter braucht noch die alte Fassung
      # Ablauf: 2027-08-01
      - dependency-name: "stripe"
`;

async function gemeldetAm(heute, issues = []) {
  const github = fakeGithub({ issues });
  await sperrenMelden(github, { text: SPERREN, heute });
  return github.gesendet;
}

function angelegteTitel(gesendet) {
  return gesendet.map(({ methode, pfad, koerper }) => `${methode} ${pfad}: ${koerper.title}`);
}

test("Abgelaufene Sperren: am letzten gültigen Tag einer Sperre wird nichts gemeldet", async () => {
  assert.deepEqual(await gemeldetAm("2027-05-09"), []);
});

test("Abgelaufene Sperren: zwei abgelaufene Einträge ergeben genau ein Issue", async () => {
  assert.deepEqual(angelegteTitel(await gemeldetAm("2027-05-11")), [`POST /issues: ${ISSUE_TITEL}`]);
});

test("Abgelaufene Sperren: das Issue nennt jeden abgelaufenen Eintrag mit Datum und keinen gültigen", async () => {
  const [{ koerper }] = await gemeldetAm("2027-05-11");
  assert.match(koerper.body, /typescript.*2027-05-09/);
  assert.match(koerper.body, /@types\/node.*2027-05-10/);
  assert.doesNotMatch(koerper.body, /stripe|2027-08-01/);
});

test("Abgelaufene Sperren: das Issue sagt, dass die Sperre entfernt oder das Datum mit Grund verlängert wird", async () => {
  const [{ koerper }] = await gemeldetAm("2027-05-11");
  assert.match(koerper.body, /entfern/i);
  assert.match(koerper.body, /verlänger/i);
  assert.match(koerper.body, /Grund/);
});

test("Abgelaufene Sperren: der Paketname @types/node benachrichtigt auf GitHub niemanden, er steht als Code", async () => {
  const [{ koerper }] = await gemeldetAm("2027-05-11");
  assert.doesNotMatch(koerper.body.replace(CODE_STELLEN, ""), /@/);
});

test("Abgelaufene Sperren: das Issue startet keinen Agenten, denn über die Verlängerung entscheidet ein Mensch", async () => {
  const [{ koerper }] = await gemeldetAm("2027-05-11");
  assert.equal((koerper.labels ?? []).includes(START_LABEL), false, `Labels: ${JSON.stringify(koerper.labels)}`);
});

const VORHANDENE_ISSUES = [
  { fall: "ist das Issue des Bots noch offen, entsteht kein zweites", vorhanden: { title: ISSUE_TITEL, autor: BOT }, neu: [] },
  { fall: "ist das Issue des Bots geschlossen, entsteht ein neues", vorhanden: { title: ISSUE_TITEL, autor: BOT, state: "closed", state_reason: "completed" }, neu: [`POST /issues: ${ISSUE_TITEL}`] },
  { fall: "ein gleichnamiges Issue eines Fremden unterdrückt die Meldung nicht", vorhanden: { title: ISSUE_TITEL, autor: "irgendwer" }, neu: [`POST /issues: ${ISSUE_TITEL}`] },
  { fall: "ein anderes offenes Issue des Bots unterdrückt die Meldung nicht", vorhanden: { title: `${ISSUE_TITEL} (alt)`, autor: BOT }, neu: [`POST /issues: ${ISSUE_TITEL}`] },
];

for (const { fall, vorhanden, neu } of VORHANDENE_ISSUES) {
  test(`Abgelaufene Sperren: ${fall}`, async () => {
    const gesendet = await gemeldetAm("2027-05-11", [issue({ number: 42, labels: [], ...vorhanden })]);
    assert.deepEqual(angelegteTitel(gesendet), neu);
  });
}

function meldeSchritte(kontext, status) {
  if (!laeuft(JOB.if, kontext)) return [];
  return laufendeSchritte(JOB, kontext, status).filter(({ run }) => String(run).includes("sperrliste-ablauf.mjs"));
}

const TAEGLICH = { github: EREIGNISSE.schedule, inputs: {} };
const VON_HAND = { github: { ...EREIGNISSE.schedule, event_name: "workflow_dispatch" }, inputs: {} };
const AUS_ANDEREM_REPO = { github: { ...EREIGNISSE.schedule, repository: "sundartha/bausystem" }, inputs: AUFRUF_EINGABEN };
const LAEUFE = [
  { fall: "im täglichen Lauf", kontext: TAEGLICH, status: GRUEN, anzahl: 1 },
  { fall: "im täglichen Lauf, wenn der Schritt davor scheitert", kontext: TAEGLICH, status: ROT, anzahl: 1 },
  { fall: "beim Start von Hand", kontext: VON_HAND, status: GRUEN, anzahl: 1 },
  { fall: "nicht nach einem Abbruch", kontext: TAEGLICH, status: ABGEBROCHEN, anzahl: 0 },
  { fall: "nicht im Aufruf durch ein anderes Repo", kontext: AUS_ANDEREM_REPO, status: GRUEN, anzahl: 0 },
  { fall: "nicht im Aufruf durch ein anderes Repo, wenn dort ein Schritt scheitert", kontext: AUS_ANDEREM_REPO, status: ROT, anzahl: 0 },
];

for (const { fall, kontext, status, anzahl } of LAEUFE) {
  test(`Abgelaufene Sperren werden gesucht: ${fall}`, () => {
    assert.equal(meldeSchritte(kontext, status).length, anzahl, "Zahl der Schritte in wackler.yml, die tools/sperrliste-ablauf.mjs starten");
  });
}

async function schrittLaeuftAm(t, jetzt, abgelehnt = "") {
  const ordner = mkdtempSync(join(tmpdir(), "abgelaufene-sperren-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  const gesendetDatei = join(ordner, "gesendet.jsonl");
  writeFileSync(gesendetDatei, "");
  const kontext = { ...TAEGLICH, github: { ...TAEGLICH.github, token: GITHUB_TOKEN_DER_UMGEBUNG } };
  const [schritt] = meldeSchritte(kontext, GRUEN);
  assert.ok(schritt, "Kein Schritt in wackler.yml startet tools/sperrliste-ablauf.mjs");
  const umgebung = runnerUmgebung({
    ...umgebungVon(schritt, kontext),
    GITHUB_REPOSITORY: "sundartha/hermes",
    NODE_OPTIONS: `--import=${VORSPANN}`,
    TEST_JETZT: jetzt,
    TEST_ABGELEHNT: abgelehnt,
    TEST_LAUF_TOKEN: GITHUB_TOKEN_DER_UMGEBUNG,
    TEST_GESENDET_DATEI: gesendetDatei,
  });
  const { status, ausgabe } = await bashSchritt(schritt, { cwd: WURZEL, umgebung });
  const gesendet = readFileSync(gesendetDatei, "utf8").split("\n").filter(Boolean).map((zeile) => JSON.parse(zeile));
  return { status, ausgabe, gesendet };
}

test("Der tägliche Lauf legt für die echte dependabot.yml ein Issue an, sobald ihre Sperren abgelaufen sind", async (t) => {
  const { status, ausgabe, gesendet } = await schrittLaeuftAm(t, "2999-01-01T04:41:00Z");
  assert.equal(status, 0, ausgabe);
  assert.deepEqual(gesendet.map(({ title }) => title), [ISSUE_TITEL]);
  assert.match(gesendet[0].body, /typescript/);
});

test("Der tägliche Lauf legt für die echte dependabot.yml kein Issue an, solange ihre Sperren gelten", async (t) => {
  const { status, ausgabe, gesendet } = await schrittLaeuftAm(t, "2026-11-09T04:41:00Z");
  assert.equal(status, 0, ausgabe);
  assert.deepEqual(gesendet, []);
});

for (const { anfrage, methode } of [{ anfrage: "das Lesen der Issues", methode: "GET" }, { anfrage: "das Anlegen des Issues", methode: "POST" }]) {
  test(`Der tägliche Lauf wird rot, wenn GitHub ${anfrage} ablehnt`, async (t) => {
    const { status, ausgabe } = await schrittLaeuftAm(t, "2999-01-01T04:41:00Z", methode);
    assert.equal(status, 1, ausgabe);
    assert.match(ausgabe, /HTTP 403/);
  });
}
