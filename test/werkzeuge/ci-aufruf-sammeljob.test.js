import assert from "node:assert/strict";
import { test } from "node:test";

import { AUFRUF_EINGABEN, EREIGNISSE, bashSchritt, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("ci.yml");
const { ci: SAMMELJOB } = WORKFLOW.jobs;
const PFLICHT_JOBS = [SAMMELJOB.needs].flat();
const DUERFEN_HEUTE_FEHLEN = ["wiederholung", "lastlauf", "nachgestellter-anruf"];
const NICHT_GRUEN = ["failure", "skipped", "cancelled"];
const PFLICHT_IM_AUFRUF = ["pruefungen", "tests"];
const PFLICHT_GRUEN = Object.fromEntries(PFLICHT_IM_AUFRUF.map((name) => [name, "success"]));

function urteil(needs, inputs) {
  const schritt = SAMMELJOB.steps.find((eintrag) => eintrag.name === "Alle Pflicht-Jobs erfolgreich");
  assert.ok(schritt, "ci hat den Schritt Alle Pflicht-Jobs erfolgreich");
  const kontext = { github: EREIGNISSE.pull_request, inputs, needs };
  const umgebung = { ...runnerUmgebung(), ...umgebungVon(schritt, kontext), NEEDS: JSON.stringify(needs) };
  return bashSchritt(schritt, { cwd: process.cwd(), umgebung });
}

function alle(ergebnis, abweichend = {}) {
  return Object.fromEntries(PFLICHT_JOBS.map((name) => [name, { result: abweichend[name] ?? ergebnis }]));
}

function heute(needs) {
  return Object.entries(needs).every(([name, { result }]) => result === "success" || (DUERFEN_HEUTE_FEHLEN.includes(name) && result === "skipped"));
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

test("Im Kontext hermes urteilt Alle Pflicht-Jobs erfolgreich für jedes Ergebnis eines Pflicht-Jobs wie heute", async () => {
  const faelle = [alle("success"), alle("success", Object.fromEntries(DUERFEN_HEUTE_FEHLEN.map((name) => [name, "skipped"])))];
  for (const name of PFLICHT_JOBS) for (const ergebnis of NICHT_GRUEN) faelle.push(alle("success", { [name]: ergebnis }));
  for (const needs of faelle) {
    const lauf = await urteil(needs, {});
    assert.equal(lauf.status === 0, heute(needs), `In hermes urteilt CI bei ${JSON.stringify(needs)} wie heute: ${lauf.ausgabe}`);
  }
  assert.equal((await urteil(alle("success", { webtests: "skipped" }), {})).status, 1, "In hermes macht webtests: skipped CI rot");
});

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
