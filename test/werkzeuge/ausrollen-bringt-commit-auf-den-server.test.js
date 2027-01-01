import assert from "node:assert/strict";
import { test } from "node:test";

import { ausrollenMitTestuhr, ausrollenStarten, repositoryAufGithub } from "../helpers/github-fuer-ausrollen.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const NIE = Infinity;

async function geprueftenCommitAusrollen(t, welt = () => ({})) {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit();
  return { live, commit, ...(await ausrollenMitTestuhr(t, { github, live, commit, ...welt({ live, commit }) })) };
}

for (const [fall, auftrag] of [
  ["Render vor der Produktion fertig ist", { fertigNachMinuten: 5, gemeldetNachMinuten: 8 }],
  ["die Produktion den Commit schon meldet, bevor Render fertig ist", { fertigNachMinuten: 8, gemeldetNachMinuten: 5 }],
]) {
  test(`Ausrollen endet grün, sobald Render live und die Produktion den Commit meldet, auch wenn ${fall}`, ZEITGRENZE, async (t) => {
    const { commit, gruen, stand, auftraege, protokoll } = await geprueftenCommitAusrollen(t, () => ({ auftrag }));
    assert.equal(gruen, true, protokoll);
    assert.deepEqual(stand, { render: "live", produktion: commit }, protokoll);
    assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`]);
  });
}

for (const [fall, welt] of [
  ["Render den Dienst Hermes nicht kennt", { dienste: ["hermes-web", "hermes-staging"] }],
  ["Render die Liste der Deploys nicht liefert", { gestoert: /\/deploys$/ }],
]) {
  test(`Render bekommt keinen Auftrag, und Ausrollen endet rot, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const github = repositoryAufGithub(t);
    const live = github.stand();
    const { exit, auftraege, protokoll } = await ausrollenStarten(t, { github, live, commit: github.commit(), ...welt });
    assert.match(protokoll, /Abbruch im Schritt/);
    assert.deepEqual({ exit, auftraege }, { exit: 1, auftraege: [] }, protokoll);
  });
}

for (const antwort of ["202 ohne Inhalt", "201 ohne Kennung", "500 trotz angelegtem Deploy", "gar nicht"]) {
  test(`Antwortet Render auf den Auftrag so: „${antwort}“, wird der neue Deploy in der Liste gefunden und kein zweiter beauftragt`, ZEITGRENZE, async (t) => {
    const auftrag = { antwort, sichtbarNachMinuten: 2, fertigNachMinuten: 5 };
    const { commit, gruen, stand, auftraege, protokoll } = await geprueftenCommitAusrollen(t, () => ({ auftrag }));
    assert.equal(gruen, true, protokoll);
    assert.deepEqual(stand, { render: "live", produktion: commit }, protokoll);
    assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`]);
  });
}

for (const [fall, weitererDeploy] of [
  ["ein früherer Deploy desselben Commits", ({ commit }) => ({ minute: -60, commit, trigger: "api" })],
  ["ein gleichzeitiger Deploy eines anderen Commits", ({ live }) => ({ minute: 1, commit: live, trigger: "api" })],
  ["ein gleichzeitiger Handstart desselben Commits", ({ commit }) => ({ minute: 1, commit, trigger: "manual" })],
]) {
  test(`Nennt Render keine Kennung, wird ${fall} nicht mit dem eigenen verwechselt`, ZEITGRENZE, async (t) => {
    const { commit, gruen, stand, auftraege, protokoll } = await geprueftenCommitAusrollen(t, (staende) => ({
      auftrag: { antwort: "202 ohne Inhalt", sichtbarNachMinuten: 2, fertigNachMinuten: 5 },
      weitereDeploys: [{ id: "dep-fremd", status: "build_failed", ...weitererDeploy(staende) }],
    }));
    assert.equal(gruen, true, protokoll);
    assert.deepEqual(stand, { render: "live", produktion: commit }, protokoll);
    assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`]);
  });
}

test("Lehnt Render den Auftrag ab, endet Ausrollen rot und nennt die Antwort von Render", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit();
  const { exit, auftraege, protokoll } = await ausrollenStarten(t, { github, live, commit, auftrag: { antwort: "abgelehnt" } });
  assert.match(protokoll, /HTTP 400/);
  assert.deepEqual({ exit, auftraege }, { exit: 1, auftraege: [`Hermes: Deploy ${commit}`] }, protokoll);
});

for (const endet of ["build_failed", "pre_deploy_failed", "canceled", "deactivated"]) {
  test(`Endet der Deploy bei Render mit ${endet}, endet Ausrollen rot und nennt diesen Zustand`, ZEITGRENZE, async (t) => {
    const { commit, gruen, auftraege, protokoll } = await geprueftenCommitAusrollen(t, () => ({ auftrag: { fertigNachMinuten: 5, endet } }));
    assert.equal(gruen, false, protokoll);
    assert.match(protokoll, new RegExp(`Rot: der Deploy endet mit ${endet}`));
    assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`]);
  });
}

test("Meldet die Produktion den Commit nicht, obwohl Render live ist, endet Ausrollen rot und behauptet nicht, dass er läuft", ZEITGRENZE, async (t) => {
  const { commit, gruen, auftraege, protokoll } = await geprueftenCommitAusrollen(t, () => ({ auftrag: { fertigNachMinuten: 5, gemeldetNachMinuten: NIE } }));
  assert.equal(gruen, false, protokoll);
  assert.match(protokoll, /Schutzgrenze im Schritt healthz/);
  assert.doesNotMatch(protokoll, new RegExp(`Produktion fährt jetzt ${commit}`));
  assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`]);
});

for (const [fall, auftrag] of [
  ["Render den Deploy sofort nennt", { fertigNachMinuten: NIE }],
  ["Render den Deploy erst nach 20 Minuten nennt", { antwort: "202 ohne Inhalt", sichtbarNachMinuten: 20, fertigNachMinuten: NIE }],
]) {
  test(`Wird der Deploy nicht fertig, bricht Ausrollen ihn 30 Minuten nach dem Auftrag ab und endet rot, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const { commit, gruen, auftraege, protokoll } = await geprueftenCommitAusrollen(t, () => ({ auftrag }));
    assert.equal(gruen, false, protokoll);
    assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`, "Abbruch dep-neu nach 30 Minuten"], protokoll);
  });
}

test("Taucht der Deploy bei Render nie auf, endet Ausrollen rot und warnt, dass der Auftrag noch laufen kann", ZEITGRENZE, async (t) => {
  const auftrag = { antwort: "202 ohne Inhalt", sichtbarNachMinuten: NIE, fertigNachMinuten: NIE };
  const { commit, gruen, auftraege, protokoll } = await geprueftenCommitAusrollen(t, () => ({ auftrag }));
  assert.equal(gruen, false, protokoll);
  assert.match(protokoll, /Auftrag.*noch laufen/);
  assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`]);
});
