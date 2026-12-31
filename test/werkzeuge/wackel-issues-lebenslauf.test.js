import assert from "node:assert/strict";
import { test } from "node:test";

import { ladeCiIssues } from "../helpers/ci-issues-laden.mjs";
import { BOT, LAUF_LINK, ROTE_TESTS, UMGEBUNG, fakeGithub, issue, masterLaeufe, neulauf, vorLaeufen } from "../helpers/wackel-github.js";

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
  ["Titel mit Testdatei", "Wackelig: test/anmeldung/sitzung.test.js"],
  ["Mutation-Titel einer Testdatei", "Wackelig: test/anmeldung/sitzung.test.js (Mutation)"],
  ["Titel mit Testdatei und Testname", "Wackelig: test/anmeldung/sitzung.test.js › Sitzung verfaellt nach Ablauf"],
];

for (const [name, title] of TESTTITEL) {
  test(`Wird nach 229 gruenen Laeufen geschlossen: ${name}`, async () => {
    const github = fakeGithub({ issues: [issue({ number: 42, title, angelegt: vorLaeufen(SCHWELLWERT) })], laeufe: masterLaeufe(400) });
    assertGeschlossen(await stabilSchliessen(github), 42, "229");
  });
}

test("Liegt der letzte Vorfall 1500 gruene Laeufe zurueck, zaehlt der Kommentar alle 1500, obwohl GitHub je Abfrage hoechstens 1000 liefert", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(1500) })], laeufe: masterLaeufe(2000) });
  assertGeschlossen(await stabilSchliessen(github), 42, "1500");
});

test("Liegen alle 5000 gruenen Laeufe nach dem letzten Vorfall, lautet der Kommentar mindestens 5000", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(5000) })], laeufe: masterLaeufe(5000) });
  assertGeschlossen(await stabilSchliessen(github), 42, "mindestens 5000");
});

test("Gibt es nur 300 Laeufe und alle liegen nach dem letzten Vorfall, lautet der Kommentar mindestens 300", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(400) })], laeufe: masterLaeufe(300) });
  assertGeschlossen(await stabilSchliessen(github), 42, "mindestens 300");
});

function laufNummern(von, bis) {
  return Array.from({ length: bis - von + 1 }, (_, index) => von + index);
}

test("Liefen in 72 von 300 gruenen Laeufen nicht alle Hermes-Tests, bleibt das Issue offen, denn nur 228 zaehlen", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(300) })], laeufe: masterLaeufe(400), mitAuswahl: laufNummern(1, 72) });
  assert.deepEqual(await stabilSchliessen(github), [], "ein Lauf, in dem der Test vielleicht gar nicht lief, belegt nicht, dass er stabil ist");
});

for (const { name, vorfall, laeufe, mitAuswahl, zahl } of [
  { name: "Liefen in 71 von 300 gruenen Laeufen nicht alle Hermes-Tests, wird geschlossen, und der Kommentar nennt 229", vorfall: 300, laeufe: 400, mitAuswahl: laufNummern(1, 71), zahl: "229" },
  { name: "Liefen in 1200 von 1500 gruenen Laeufen nicht alle Hermes-Tests, wird geschlossen, und der Kommentar nennt 300", vorfall: 1500, laeufe: 2000, mitAuswahl: laufNummern(1, 1200), zahl: "300" },
  { name: "Ist der einzige Lauf vor dem Vorfall einer mit Auswahl, nennt der Kommentar die genaue Zahl 250 ohne mindestens", vorfall: 300, laeufe: 301, mitAuswahl: [...laufNummern(1, 50), 301], zahl: "250" },
  { name: "Reichen die Laeufe nicht bis zum Vorfall zurueck und hatten 50 von 300 eine Auswahl, lautet der Kommentar mindestens 250", vorfall: 400, laeufe: 300, mitAuswahl: laufNummern(1, 50), zahl: "mindestens 250" },
]) {
  test(name, async () => {
    const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(vorfall) })], laeufe: masterLaeufe(laeufe), mitAuswahl });
    assertGeschlossen(await stabilSchliessen(github), 42, zahl);
  });
}

test("Endet ein Lauf mit Auswahl, waehrend --stabil liest, zaehlt er nicht als Lauf mit allen Tests: 228 bleiben offen", async () => {
  const issues = [issue({ number: 42, angelegt: vorLaeufen(229) })];
  const alle = masterLaeufe(400);
  const vorher = fakeGithub({ issues, laeufe: alle.filter(({ id }) => id !== 1) });
  const nachher = fakeGithub({ issues, laeufe: alle, mitAuswahl: [1] });
  let stand = vorher;
  const lesen = async (pfad) => {
    const antwort = await stand.lesen(pfad);
    stand = nachher;
    return antwort;
  };
  assert.deepEqual(await stabilSchliessen({ ...nachher, lesen }), [], "der gerade beendete Lauf hatte nur eine Auswahl der Tests");
});

test("Laesst sich nicht lesen, in welchen Laeufen nur eine Auswahl lief, scheitert --stabil und schliesst nichts", async () => {
  const github = fakeGithub({ issues: [issue({ number: 42, angelegt: vorLaeufen(300) })], laeufe: masterLaeufe(400) });
  const lesen = async (pfad) => {
    if (pfad.startsWith("/actions/artifacts")) throw new Error("HTTP 502");
    return github.lesen(pfad);
  };
  await assert.rejects(stabilSchliessen({ ...github, lesen }), /HTTP 502/);
  assert.deepEqual(github.gesendet, [], "ohne diese Angabe ist nichts belegt");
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
  assert.deepEqual(kommentare.map(({ pfad, koerper }) => [pfad, koerper.body]), [[`/issues/${nummer}/comments`, `Neulauf-Wackler Nr. ${zaehler}: ${LAUF_LINK}${ROTE_TESTS}`]]);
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

const JOBS_VERSUCH_1 = "/actions/runs/900/attempts/1/jobs";

function mitGelesenenPfaden(github, jobs) {
  const gelesen = [];
  const { lesen, alleSeiten } = github;
  return Object.assign(github, {
    gelesen,
    lesen: async (pfad) => {
      gelesen.push(pfad);
      return jobs !== undefined && pfad.startsWith(JOBS_VERSUCH_1) ? { jobs } : lesen(pfad);
    },
    alleSeiten: async (pfad) => {
      gelesen.push(pfad);
      return alleSeiten(pfad);
    },
  });
}

function issuePfade(github) {
  return github.gelesen.filter((pfad) => pfad.startsWith("/issues"));
}

const OHNE_WACKLER_TITEL = [
  ["nur der Sammeljob CI", [{ id: 13, name: "CI", conclusion: "failure" }]],
  ["nur Rotprobe ohne Basis-rot-Zeile", [{ id: 12, name: "Rotprobe", conclusion: "failure" }, { id: 13, name: "CI", conclusion: "failure" }]],
];

for (const [name, jobs] of OHNE_WACKLER_TITEL) {
  test(`Versuch 2, im Versuch 1 war ${name} rot: keine Issue-Liste und kein Issue-Kommentar wird gelesen, nichts gesendet`, async () => {
    const issues = [issue({ number: 42 }), issue({ number: 41, state: "closed", state_reason: "completed" })];
    const github = mitGelesenenPfaden(fakeGithub({ issues, kommentare: { 42: [neulauf(1, 10)], 41: [neulauf(1, 400)] } }), jobs);
    await ciIssues.wacklerErfassen(github, UMGEBUNG);
    assert.deepEqual(issuePfade(github), [], "ohne Wackler-Titel liest die Wackel-Erfassung weder offene noch geschlossene Issues noch deren Kommentare");
    assert.deepEqual(github.gesendet, [], "ohne Wackler-Titel wird nichts gesendet");
  });
}

test("Versuch 2, im Versuch 1 war Tests 3/12 mit lesbarem Test rot: das geschlossene Bot-Wackel-Issue wird wie bisher wiedereroeffnet", async () => {
  const github = mitGelesenenPfaden(fakeGithub({ issues: [issue({ number: 42, state: "closed", state_reason: "completed" })], kommentare: { 42: [neulauf(1, 400)] } }));
  await ciIssues.wacklerErfassen(github, UMGEBUNG);
  assertWiedereroeffnet(github.gesendet, 42, 3);
});
