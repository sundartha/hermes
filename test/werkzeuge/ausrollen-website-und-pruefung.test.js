import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ausrollenMitTestuhr, repositoryAufGithub } from "../helpers/github-fuer-ausrollen.js";
import { PROBE_SKRIPT } from "../helpers/hermes-fuer-auth-probe.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const NIE = Infinity;
const PROBE_OHNE_BEFUND = /gegen Produktion: Exit 0/;

async function ausrollen(t, { geaendert = {}, ...welt } = {}) {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit(geaendert);
  return { live, commit, ...(await ausrollenMitTestuhr(t, { github, live, commit, ...welt })) };
}

test("Die Website bekommt denselben Commit wie der Server, und zwar erst, nachdem die Produktion ihn meldet", ZEITGRENZE, async (t) => {
  const { commit, gruen, verlauf, protokoll } = await ausrollen(t, { auftrag: { fertigNachMinuten: 5, gemeldetNachMinuten: 8 }, website: { fertigNachMinuten: 3 } });
  assert.deepEqual(verlauf, [`Hermes: Deploy ${commit}`, `Produktion meldet ${commit}`, `hermes-web: Deploy ${commit}`], protokoll);
  assert.equal(gruen, true, protokoll);
});

test("Ausrollen endet grün, wenn Server und Website live sind und die Produktion jede Adresse wie erwartet beantwortet", ZEITGRENZE, async (t) => {
  const { commit, gruen, stand, protokoll } = await ausrollen(t);
  assert.equal(gruen, true, protokoll);
  assert.deepEqual(stand, { server: "live", produktion: commit, website: "live" });
  assert.match(protokoll, PROBE_OHNE_BEFUND);
  assert.match(protokoll, /POST \/mcp tools\/list ohne Anmeldung: HTTP 401/);
});

for (const [fall, welt, meldung] of [
  ["eine geschützte Adresse offen ist", { abweichend: { "GET /api/state": 200 } }, /Abweichung: GET \/api\/state erwartet 403, ist 200/],
  ["die Produktion ihr OpenAI-Token nicht ausliefert", { abweichend: { "GET /.well-known/openai-apps-challenge": 404 } }, /Abweichung: GET \/\.well-known\/openai-apps-challenge erwartet 200, ist 404/],
  ["die Produktion ihre Startseite selbst ausliefert, statt auf sundartha.com zu leiten", { abweichend: { "GET /": 200 } }, /Abweichung: GET \/ erwartet 301, ist 200/],
  ["POST /mcp die Werkzeuge ohne Anmeldung nennt", { werkzeugliste: 200 }, /POST \/mcp tools\/list ohne Anmeldung: HTTP 200, erwartet 401/],
]) {
  test(`Ausrollen endet sofort rot, nennt die Adresse und rollt nichts zurück, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const { commit, gruen, proben, auftraege, protokoll } = await ausrollen(t, welt);
    assert.match(protokoll, meldung);
    assert.equal(gruen, false, protokoll);
    assert.equal(proben.at(-1) - proben[0], 0, "Minuten vom ersten bis zum letzten Versuch");
    assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`, `hermes-web: Deploy ${commit}`]);
  });
}

test("Trifft die Probe zuerst noch eine Instanz mit dem alten Commit und eine Minute später den neuen, endet Ausrollen grün", ZEITGRENZE, async (t) => {
  const { commit, gruen, protokoll } = await ausrollen(t, { alteInstanzMinuten: 1 });
  assert.equal(gruen, true, protokoll);
  assert.match(protokoll, new RegExp(`Produktion meldet noch nicht den Commit ${commit}`));
  assert.doesNotMatch(protokoll, /Staging meldet/);
});

test("Trifft die Probe drei Minuten lang nur den alten Commit, endet Ausrollen rot und nennt den erwarteten", ZEITGRENZE, async (t) => {
  const { commit, gruen, proben, protokoll } = await ausrollen(t, { alteInstanzMinuten: NIE });
  assert.equal(gruen, false, protokoll);
  assert.match(protokoll, new RegExp(`Frist abgelaufen: Produktion meldet nicht den erwarteten Commit ${commit}`));
  assert.equal(proben.at(-1) - proben[0], 3, "Minuten vom ersten bis zum letzten Versuch");
});

for (const [fall, website, meldung, danach] of [
  ["Render ihren Auftrag ablehnt", { antwort: "abgelehnt" }, /HTTP 400/, []],
  ["ihr Deploy scheitert", { endet: "build_failed" }, /Rot: der Deploy endet mit build_failed/, []],
  ["ihr Deploy nicht fertig wird", { fertigNachMinuten: NIE }, /Schutzgrenze im Schritt deploy_status/, ["Abbruch dep-webneu nach 30 Minuten"]],
]) {
  test(`Die Produktion wird trotzdem geprüft, und Ausrollen endet rot, wenn bei der Website ${fall}`, ZEITGRENZE, async (t) => {
    const { commit, gruen, stand, auftraege, protokoll } = await ausrollen(t, { website });
    assert.match(protokoll, PROBE_OHNE_BEFUND);
    assert.match(protokoll, meldung);
    assert.equal(gruen, false, protokoll);
    assert.equal(stand.produktion, commit);
    assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`, `hermes-web: Deploy ${commit}`, ...danach]);
  });
}

for (const [fall, welt, meldung] of [
  ["jemand dort inzwischen von Hand einen Deploy gestartet hat", { weitereDeploys: [{ id: "dep-vonhand", dienst: "hermes-web", minute: 2, commit: "b".repeat(40), trigger: "manual", status: "build_in_progress" }] }, /hermes-web: .*läuft noch ein Deploy/],
  ["Render die Liste ihrer Deploys dann nicht liefert", { gestoert: /\/srv-hermesweb2\/deploys$/, gestoertAbMinute: 2 }, /Abbruch im Schritt deploy_liste: HTTP 500/],
]) {
  test(`Ist der Server live, bekommt die Website keinen Auftrag, die Produktion wird trotzdem geprüft, und Ausrollen endet rot, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const { commit, gruen, stand, auftraege, protokoll } = await ausrollen(t, { auftrag: { fertigNachMinuten: 5 }, ...welt });
    assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`], protokoll);
    assert.match(protokoll, meldung);
    assert.match(protokoll, PROBE_OHNE_BEFUND);
    assert.equal(stand.produktion, commit);
    assert.equal(gruen, false, protokoll);
  });
}

test("Ein Deploy der Website, der während des Server-Deploys begann und scheiterte, wird nicht mit dem eigenen verwechselt", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit();
  const { gruen, stand, protokoll } = await ausrollenMitTestuhr(t, {
    github,
    live,
    commit,
    auftrag: { fertigNachMinuten: 5 },
    website: { antwort: "202 ohne Inhalt", sichtbarNachMinuten: 2, fertigNachMinuten: 4 },
    weitereDeploys: [{ id: "dep-fremd", dienst: "hermes-web", minute: 2, commit, trigger: "api", status: "build_failed" }],
  });
  assert.equal(gruen, true, protokoll);
  assert.deepEqual(stand, { server: "live", produktion: commit, website: "live" });
});

test("Ändert der ausgerollte Commit, was eine Adresse antworten soll, prüft Ausrollen die Produktion nach diesem Commit", ZEITGRENZE, async (t) => {
  const neueProbe = readFileSync(PROBE_SKRIPT, "utf8").replace("oeffentlich|GET|/api/plans|200|", "fehlt|GET|/api/plans|410|");
  const { gruen, protokoll } = await ausrollen(t, { geaendert: { "scripts/probe-auth.sh": neueProbe }, abweichend: { "GET /api/plans": 410 } });
  assert.match(protokoll, PROBE_OHNE_BEFUND);
  assert.equal(gruen, true, protokoll);
});
