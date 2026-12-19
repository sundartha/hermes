import assert from "node:assert/strict";
import { test } from "node:test";

import { ladeCiIssues } from "../helpers/ci-issues-laden.mjs";
import { BOT, LAUF_LINK, UMGEBUNG, fakeGithub, issue, masterLaeufe, neulauf, vorLaeufen } from "../helpers/wackel-github.js";

const ciIssues = await ladeCiIssues();

const SCHWELLWERT = 229;

function wiederGeoeffnet(wer, vor) {
  return { event: "reopened", actor: { login: wer }, created_at: vorLaeufen(vor) };
}

async function stabilSchliessen(github) {
  const schliessen = ciIssues.stabileWacklerSchliessen;
  assert.equal(typeof schliessen, "function", "tools/ci-issues.mjs exportiert stabileWacklerSchliessen(github), den Eingang von --stabil");
  await schliessen(github);
  return github.gesendet;
}

function stabilKommentar(text) {
  return `Stabil: ${text} grüne Läufe auf master seit dem letzten Vorfall (Schwellwert ${SCHWELLWERT}).`;
}

function assertGeschlossen(gesendet, nummer, zahlText) {
  assert.equal(gesendet.length, 2, `genau Schliessen und Kommentar an #${nummer}, gesendet: ${JSON.stringify(gesendet)}`);
  const schliessen = gesendet.find(({ methode }) => methode === "PATCH");
  assert.equal(schliessen?.pfad, `/issues/${nummer}`, "Issue wird per PATCH geschlossen");
  assert.equal(schliessen.koerper.state, "closed");
  assert.equal(schliessen.koerper.state_reason, "completed");
  const kommentar = gesendet.find(({ methode }) => methode === "POST");
  assert.equal(kommentar?.pfad, `/issues/${nummer}/comments`);
  assert.equal(kommentar.koerper.body, stabilKommentar(zahlText));
}

test("Nach 229 gruenen Master-Laeufen seit der Anlage wird das Bot-Wackel-Issue geschlossen und kommentiert", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(SCHWELLWERT) })], laeufe: masterLaeufe(400) });
  assertGeschlossen(await stabilSchliessen(github), 42, "229");
});

test("Nach 240 gruenen Master-Laeufen nennt der Kommentar die gezaehlte Zahl 240", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(240) })], laeufe: masterLaeufe(400) });
  assertGeschlossen(await stabilSchliessen(github), 42, "240");
});

test("Bei 228 gruenen Master-Laeufen wird nichts gesendet, PR-Laeufe und rote oder abgebrochene Laeufe zaehlen nicht", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(228) })], laeufe: masterLaeufe(400) });
  assert.deepEqual(await stabilSchliessen(github), [], "unter dem Schwellwert bleibt das Issue offen und unkommentiert");
});

test("Ein geschlossenes Bot-Wackel-Issue wird von --stabil nicht angefasst, nur das offene", async () => {
  const issues = [issue({ number: 41, state: "closed", state_reason: "completed", angelegt: vorLaeufen(300) }), issue({ number: 42, title: "Wackelig: test/a/b.test.js › x", angelegt: vorLaeufen(300) })];
  assertGeschlossen(await stabilSchliessen(fakeGithub({ issues, laeufe: masterLaeufe(400) })), 42, "300");
});

test("Anlage vor 500 Laeufen, Neulauf-Wackler Nr. 4 vor 100 Laeufen ergibt kein Schliessen", async () => {
  const kommentare = { 42: [neulauf(2, 400), neulauf(3, 300), neulauf(4, 100)] };
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(500) })], kommentare, laeufe: masterLaeufe(600) });
  assert.deepEqual(await stabilSchliessen(github), [], "gezaehlt wird ab dem juengsten Neulauf-Wackler-Kommentar");
});

test("Ein juengerer Kommentar von Hand setzt die Zaehlung nicht zurueck: 300 Laeufe seit Neulauf-Wackler Nr. 2", async () => {
  const kommentare = { 42: [neulauf(2, 300), { body: "Kommentar von Hand", created_at: vorLaeufen(10), user: { login: "jonas986" } }] };
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(500) })], kommentare, laeufe: masterLaeufe(600) });
  assertGeschlossen(await stabilSchliessen(github), 42, "300");
});

const FREMDE_ISSUES = [
  ["von Hand angelegt mit Wackelig-Titel", { autor: "Antonio20045" }],
  ["von sundartha-agent[bot] angelegt", { autor: "sundartha-agent[bot]" }],
  ["vom Bot, aber ohne Titel Wackelig: (Sammel-Issue)", { title: "Sammel-Issue: wackelige Tests im Dezember" }],
  ["PR-Jobtitel Abdeckung 3/12", { title: "Wackelig: Abdeckung 3/12" }],
  ["PR-Jobtitel Mutation 2/14", { title: "Wackelig: Mutation 2/14" }],
  ["PR-Jobtitel Rotprobe", { title: "Wackelig: Rotprobe" }],
  ["PR-Jobtitel Wiederholung 3/10", { title: "Wackelig: Wiederholung 3/10" }],
];

for (const [name, felder] of FREMDE_ISSUES) {
  test(`Nie geschlossen und nie kommentiert, auch bei 10000 gruenen Laeufen: ${name}`, async () => {
    const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(10_000), ...felder })], laeufe: masterLaeufe(10_000) });
    assert.deepEqual(await stabilSchliessen(github), [], "nur Bot-Wackel-Issues ohne PR-Jobtitel werden geschlossen");
  });
}

const TESTTITEL = [
  ["Mutation-Titel einer Testdatei", "Wackelig: test/anmeldung/sitzung.test.js (Mutation)"],
  ["Titel mit Testdatei und Testname", "Wackelig: test/anmeldung/sitzung.test.js › Sitzung verfaellt nach Ablauf"],
];

for (const [name, title] of TESTTITEL) {
  test(`Wird nach 229 gruenen Laeufen geschlossen: ${name}`, async () => {
    const github = fakeGithub({ issues: [issue({ number: 42, title, angelegt: vorLaeufen(SCHWELLWERT) })], laeufe: masterLaeufe(400) });
    assertGeschlossen(await stabilSchliessen(github), 42, "229");
  });
}

test("Endet das Blaettern am Deckel von 1000 Laeufen mit einer leeren Seite, lautet der Kommentar mindestens 1000", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(5000) })], laeufe: masterLaeufe(5000) });
  assertGeschlossen(await stabilSchliessen(github), 42, "mindestens 1000");
});

test("Gibt es nur 300 Laeufe und alle liegen nach dem letzten Vorfall, lautet der Kommentar mindestens 300", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(400) })], laeufe: masterLaeufe(300) });
  assertGeschlossen(await stabilSchliessen(github), 42, "mindestens 300");
});

test("Neulauf-Wackler vor 300 Laeufen und von Hand wieder geoeffnet vor 100 Laeufen ergibt kein Schliessen", async () => {
  const ereignisse = { 42: [{ event: "closed", actor: { login: BOT }, created_at: vorLaeufen(150) }, wiederGeoeffnet("jonas986", 100)] };
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(500) })], kommentare: { 42: [neulauf(2, 300)] }, ereignisse, laeufe: masterLaeufe(600) });
  assert.deepEqual(await stabilSchliessen(github), [], "die Ruhestrecke zaehlt erst ab dem Wiederoeffnen von Hand");
});

test("Ein reopened durch github-actions[bot] setzt die Zaehlung nicht zurueck: 300 Laeufe seit Neulauf-Wackler", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(500) })], kommentare: { 42: [neulauf(2, 300)] }, ereignisse: { 42: [wiederGeoeffnet(BOT, 100)] }, laeufe: masterLaeufe(600) });
  assertGeschlossen(await stabilSchliessen(github), 42, "300");
});

async function wacklerMelden(daten) {
  const github = fakeGithub(daten);
  await ciIssues.wacklerErfassen(github, UMGEBUNG);
  return github.gesendet;
}

function assertWiedereroeffnet(gesendet, nummer, zaehler) {
  assert.equal(gesendet.some(({ pfad, methode }) => pfad === "/issues" && methode === "POST"), false, `kein neues Issue, das geschlossene #${nummer} wird wiedereroeffnet`);
  const oeffnen = gesendet.filter(({ methode }) => methode === "PATCH");
  assert.deepEqual(oeffnen.map(({ pfad, koerper }) => [pfad, koerper.state]), [[`/issues/${nummer}`, "open"]], `nur #${nummer} wird wiedereroeffnet`);
  const kommentare = gesendet.filter(({ methode }) => methode === "POST");
  assert.deepEqual(kommentare.map(({ pfad, koerper }) => [pfad, koerper.body]), [[`/issues/${nummer}/comments`, `Neulauf-Wackler Nr. ${zaehler}: ${LAUF_LINK}`]]);
}

for (const state_reason of ["completed", "not_planned"]) {
  test(`Wackler zu geschlossenem Bot-Wackel-Issue (${state_reason}) oeffnet es wieder mit Neulauf-Wackler Nr. 4 nach 2 Kommentaren`, async () => {
    const gesendet = await wacklerMelden({ issues: [issue({ number: 42, state: "closed", state_reason })], kommentare: { 42: [neulauf(1, 400), neulauf(2, 300), { body: "Stabil: 240 grüne Läufe", created_at: vorLaeufen(10) }] } });
    assertWiedereroeffnet(gesendet, 42, 4);
  });
}

test("Mehrere geschlossene Bot-Wackel-Issues zum selben Titel: nur das mit der hoechsten Nummer wird wiedereroeffnet", async () => {
  const issues = [30, 42, 35].map((number) => issue({ number, state: "closed", state_reason: "completed" }));
  const gesendet = await wacklerMelden({ issues, kommentare: { 30: [neulauf(1, 900)], 42: [neulauf(1, 400)], 35: [neulauf(1, 600), neulauf(2, 500)] } });
  assertWiedereroeffnet(gesendet, 42, 3);
});
