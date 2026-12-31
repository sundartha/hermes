import assert from "node:assert/strict";
import { test } from "node:test";

import { AUFRUF_EINGABEN, EREIGNISSE, bashSchritt, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("ci.yml");
const { ci: SAMMELJOB } = WORKFLOW.jobs;
const PFLICHT_JOBS = [SAMMELJOB.needs].flat();
const NICHT_GRUEN = ["failure", "skipped", "cancelled"];
const PFLICHT_IM_AUFRUF = ["pruefungen", "tests"];
const PFLICHT_GRUEN = Object.fromEntries(PFLICHT_IM_AUFRUF.map((name) => [name, "success"]));

function urteil(needs, inputs) {
  const schritt = SAMMELJOB.steps.find((eintrag) => eintrag.name === "Alle Pflicht-Jobs erfolgreich");
  assert.ok(schritt, "ci hat den Schritt Alle Pflicht-Jobs erfolgreich");
  const kontext = { github: EREIGNISSE.pull_request, inputs, needs };
  const umgebung = { ...runnerUmgebung(), ...umgebungVon(schritt, kontext) };
  return bashSchritt(schritt, { cwd: process.cwd(), umgebung });
}

function alle(ergebnis, abweichend = {}) {
  return Object.fromEntries(PFLICHT_JOBS.map((name) => [name, { result: abweichend[name] ?? ergebnis }]));
}

test("Im Aufruf ist Alle Pflicht-Jobs erfolgreich grün, wenn pruefungen und tests grün sind und die übrigen Jobs grün oder übersprungen sind", async () => {
  for (const needs of [alle("skipped", PFLICHT_GRUEN), alle("success"), alle("success", { semgrep: "skipped" })]) {
    const lauf = await urteil(needs, AUFRUF_EINGABEN);
    assert.equal(lauf.status, 0, `Im Aufruf ist CI grün bei ${JSON.stringify(needs)}: ${lauf.ausgabe}`);
  }
});

test("Im Aufruf ist Alle Pflicht-Jobs erfolgreich rot, wenn pruefungen oder tests rot, übersprungen oder abgebrochen ist", async () => {
  for (const pflicht of PFLICHT_IM_AUFRUF) {
    for (const ergebnis of NICHT_GRUEN) {
      const lauf = await urteil(alle("skipped", { ...PFLICHT_GRUEN, [pflicht]: ergebnis }), AUFRUF_EINGABEN);
      assert.equal(lauf.status, 1, `Im Aufruf macht ${pflicht}: ${ergebnis} CI rot`);
      assert.match(lauf.ausgabe, new RegExp(`${pflicht}: ${ergebnis}`), `CI nennt ${pflicht}: ${ergebnis}`);
    }
  }
});

for (const [fall, needs] of [
  ["alle Jobs grün sind", alle("success")],
  ["Wiederholung, Lastlauf und nachgestellter Anruf übersprungen sind und der Rest grün ist", alle("success", { wiederholung: "skipped", lastlauf: "skipped", "nachgestellter-anruf": "skipped" })],
]) {
  test(`In hermes ist CI grün, wenn ${fall}`, async () => {
    const lauf = await urteil(needs, {});
    assert.equal(lauf.status, 0, lauf.ausgabe);
  });
}

const DUERFEN_NICHT_FEHLEN = ["pruefungen", "semgrep", "tests", "webtests", "widget-browser", "widget-auswahl", "website-auswahl", "verteilung"];
const ALLE_JOBS = [...DUERFEN_NICHT_FEHLEN, "wiederholung", "lastlauf", "nachgestellter-anruf"];

for (const [ergebnis, genannt] of [
  ["failure", ALLE_JOBS],
  ["cancelled", ALLE_JOBS],
  ["skipped", DUERFEN_NICHT_FEHLEN],
]) {
  test(`In hermes macht ${ergebnis} CI rot bei ${genannt.join(", ")}`, async () => {
    const lauf = await urteil(alle(ergebnis), {});
    assert.equal(lauf.status, 1, lauf.ausgabe);
    const jobs = [...lauf.ausgabe.matchAll(/([\w-]+): (?:failure|cancelled|skipped)/g)].map(([, job]) => job);
    assert.deepEqual(jobs.toSorted(), genannt.toSorted());
  });
}

function mitWebsite(webtests, auswahl, betroffen) {
  const outputs = betroffen === undefined ? {} : { betroffen };
  return { ...alle("success", { webtests }), "website-auswahl": { result: auswahl, outputs } };
}

test("Überspringt hermes die Website-Tests, weil die Änderung die Website nicht erreicht, ist CI grün", async () => {
  const lauf = await urteil(mitWebsite("skipped", "success", "false"), {});
  assert.equal(lauf.status, 0, lauf.ausgabe);
});

for (const [fall, needs, genannt] of [
  ["die Website-Tests übersprungen sind, obwohl die Änderung die Website erreicht", mitWebsite("skipped", "success", "true"), "webtests: skipped"],
  ["die Website-Tests übersprungen sind und die Auswahl nichts ausgibt", mitWebsite("skipped", "success"), "webtests: skipped"],
  ["die Website-Tests übersprungen sind und die Auswahl ein leeres Ergebnis ausgibt", mitWebsite("skipped", "success", ""), "webtests: skipped"],
  ["die Auswahl der Website-Tests scheitert", mitWebsite("skipped", "failure", "false"), "website-auswahl: failure"],
  ["die Auswahl der Website-Tests abgebrochen wird", mitWebsite("skipped", "cancelled", "false"), "website-auswahl: cancelled"],
  ["die Auswahl der Website-Tests übersprungen wird", mitWebsite("skipped", "skipped"), "website-auswahl: skipped"],
  ["ein Website-Test rot ist", mitWebsite("failure", "success", "true"), "webtests: failure"],
  ["die Website-Tests abgebrochen werden", mitWebsite("cancelled", "success", "true"), "webtests: cancelled"],
]) {
  test(`In hermes ist CI rot und nennt den Job, wenn ${fall}`, async () => {
    const lauf = await urteil(needs, {});
    assert.equal(lauf.status, 1, `CI ist rot: ${lauf.ausgabe}`);
    assert.match(lauf.ausgabe, new RegExp(genannt));
  });
}

function mitVerteilung(tests, verteilung, anzahl) {
  const outputs = anzahl === undefined ? {} : { anzahl };
  return { ...alle("success", { tests }), verteilung: { result: verteilung, outputs } };
}

test("Überspringt hermes die Tests, weil die Änderung keine Testdatei erreicht, ist CI grün", async () => {
  const lauf = await urteil(mitVerteilung("skipped", "success", "0"), {});
  assert.equal(lauf.status, 0, lauf.ausgabe);
});

for (const [fall, needs, genannt, inputs = {}] of [
  ["In hermes sind die Tests übersprungen, obwohl die Verteilung 3 Teile meldet", mitVerteilung("skipped", "success", "3"), "tests: skipped"],
  ["In hermes sind die Tests übersprungen, und die Verteilung meldet keine Anzahl", mitVerteilung("skipped", "success"), "tests: skipped"],
  ["In hermes sind die Tests übersprungen, und die Verteilung meldet eine leere Anzahl", mitVerteilung("skipped", "success", ""), "tests: skipped"],
  ["In hermes scheitert die Verteilung, nachdem sie 0 Teile gemeldet hat", mitVerteilung("skipped", "failure", "0"), "verteilung: failure"],
  ["In hermes ist ein Test rot, obwohl die Verteilung 0 Teile meldet", mitVerteilung("failure", "success", "0"), "tests: failure"],
  ["In hermes werden die Tests abgebrochen, obwohl die Verteilung 0 Teile meldet", mitVerteilung("cancelled", "success", "0"), "tests: cancelled"],
  ["Im Aufruf aus einem anderen Repo sind die Tests übersprungen, und die Verteilung meldet 0 Teile", mitVerteilung("skipped", "success", "0"), "tests: skipped", AUFRUF_EINGABEN],
]) {
  test(`${fall}: CI ist rot und nennt den Job`, async () => {
    const lauf = await urteil(needs, inputs);
    assert.equal(lauf.status, 1, `CI ist rot: ${lauf.ausgabe}`);
    assert.match(lauf.ausgabe, new RegExp(genannt));
  });
}
