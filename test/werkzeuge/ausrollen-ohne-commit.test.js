import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { ausrollenStarten, repositoryAufGithub } from "../helpers/github-fuer-ausrollen.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const LETZTE_LAEUFE = 500;
const ZWEI_TAGE_VOR_DEM_LIVE_DEPLOY = -4320;
const VOR_DEM_LIVE_DEPLOY = -2880;
const NACH_DEM_LIVE_DEPLOY = -60;
const TABELLE_WEG = { "src/db/migrations/20270101110000_tabelle_weg.sql": "DROP TABLE alt;\n" };
const SPALTE_WEG = { "src/db/migrations/20270101120000_spalte_weg.sql": "ALTER TABLE anruf DROP COLUMN alt;\n" };

function ohneCommitAusrollen(t, welt) {
  return ausrollenStarten(t, { commit: "", ...welt });
}

function ausgerollt({ exit, protokoll, auftraege }, commit) {
  assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`, `hermes-web: Deploy ${commit}`], protokoll);
  assert.equal(exit, 0, protokoll);
}

function abgelehnt({ exit, protokoll, auftraege }, grund) {
  assert.match(protokoll, grund);
  assert.deepEqual({ exit, auftraege }, { exit: 1, auftraege: [] }, protokoll);
}

function dreiStaende(t) {
  const github = repositoryAufGithub(t);
  return { github, live: github.stand(), aelter: github.commit(), neuester: github.commit() };
}

test("Ohne Commit rollt der Ablauf den neuesten Commit auf master mit grünem Staging-Lauf aus", ZEITGRENZE, async (t) => {
  const { github, live, aelter, neuester } = dreiStaende(t);
  const laeufe = [{ commit: neuester, art: "gruen" }, { commit: aelter, art: "gruen" }];
  ausgerollt(await ohneCommitAusrollen(t, { github, live, laeufe }), neuester);
});

for (const [fall, arten] of [
  ["rot war", ["rot"]],
  ["übersprungen wurde", ["uebersprungen"]],
  ["abgebrochen wurde", ["abgebrochen"]],
  ["noch läuft", ["laufend"]],
  ["nur eine Alarmprobe war", ["alarmprobe"]],
  ["rot war, nachdem ein früherer grün war", ["rot", "gruen"]],
]) {
  test(`Ohne Commit übergeht der Ablauf den neuesten Commit und nimmt den grünen davor, wenn der letzte Staging-Lauf des neuesten ${fall}`, ZEITGRENZE, async (t) => {
    const { github, live, aelter, neuester } = dreiStaende(t);
    const laeufe = [...arten.map((art) => ({ commit: neuester, art })), { commit: aelter, art: "gruen" }];
    ausgerollt(await ohneCommitAusrollen(t, { github, live, laeufe }), aelter);
  });
}

test("Ohne Commit zählt ein grüner Staging-Lauf auch, wenn ein späterer Lauf desselben Commits übersprungen wurde", ZEITGRENZE, async (t) => {
  const { github, live, aelter, neuester } = dreiStaende(t);
  const laeufe = [{ commit: neuester, art: "uebersprungen" }, { commit: neuester, art: "gruen" }, { commit: aelter, art: "gruen" }];
  ausgerollt(await ohneCommitAusrollen(t, { github, live, laeufe }), neuester);
});

test("Ohne Commit übergeht der Ablauf einen grünen Staging-Lauf auf einem anderen Zweig", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit();
  github.neuerZweig("nebenzweig", commit);
  const laeufe = [{ commit: github.commit(), art: "gruen", zweig: "nebenzweig" }, { commit, art: "gruen" }];
  ausgerollt(await ohneCommitAusrollen(t, { github, live, laeufe }), commit);
});

test("Ohne Commit findet der Ablauf einen grünen Staging-Lauf, der 500 Läufe zurückliegt", ZEITGRENZE, async (t) => {
  const { github, live, aelter, neuester } = dreiStaende(t);
  const laeufe = [...Array(LETZTE_LAEUFE - 1).fill({ commit: neuester, art: "uebersprungen" }), { commit: aelter, art: "gruen" }];
  ausgerollt(await ohneCommitAusrollen(t, { github, live, laeufe }), aelter);
});

test("Ohne Commit bekommt Render keinen Auftrag, wenn keiner der letzten 500 Staging-Läufe grün war", ZEITGRENZE, async (t) => {
  const { github, live, aelter, neuester } = dreiStaende(t);
  const laeufe = [...Array(LETZTE_LAEUFE).fill({ commit: neuester, art: "uebersprungen" }), { commit: aelter, art: "gruen" }];
  abgelehnt(await ohneCommitAusrollen(t, { github, live, laeufe }), /500 Staging-Läufe/);
});

for (const [was, githubGestoert] of [
  ["die Liste der Staging-Läufe", /\/staging\.yml\/runs$/],
  ["die Jobs des neuesten Staging-Laufs", /\/runs\/1\/jobs$/],
]) {
  test(`Ohne Commit bekommt Render keinen Auftrag, auch nicht für einen älteren Commit, wenn GitHub ${was} nicht liefert`, ZEITGRENZE, async (t) => {
    const { github, live, aelter, neuester } = dreiStaende(t);
    const laeufe = [{ commit: neuester, art: "gruen" }, { commit: aelter, art: "gruen" }];
    abgelehnt(await ohneCommitAusrollen(t, { github, live, laeufe, githubGestoert }), /HTTP 500/);
  });
}

test("Ohne Commit bekommt Render keinen Auftrag, wenn der neueste grün geprüfte Commit älter ist als die Produktion", ZEITGRENZE, async (t) => {
  const { github, aelter, neuester } = dreiStaende(t);
  abgelehnt(await ohneCommitAusrollen(t, { github, live: neuester, laeufe: [{ commit: aelter, art: "gruen" }] }), new RegExp(`${aelter} ist älter als die Produktion`));
});

function zurueckgerollteProduktion(t) {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const kaputt = github.commit();
  const weitereDeploys = [{ id: "dep-kaputt", minute: ZWEI_TAGE_VOR_DEM_LIVE_DEPLOY, commit: kaputt, trigger: "api", status: "deactivated" }];
  return { kaputt, welt: { github, live, liveDeploys: { Hermes: { trigger: "rollback" } }, laeufe: [{ commit: kaputt, art: "gruen" }], weitereDeploys } };
}

for (const [fall, spaetere] of [
  ["zurückgerollt wurde", () => []],
  ["zurückgerollt wurde und danach ein Deploy gescheitert ist", (commit) => [{ id: "dep-gescheitert", minute: NACH_DEM_LIVE_DEPLOY, commit, trigger: "manual", status: "build_failed" }]],
]) {
  test(`Ohne Commit bekommt Render keinen Auftrag, wenn die Produktion ${fall}, und das Protokoll verlangt einen neuen Start mit Commit`, ZEITGRENZE, async (t) => {
    const { kaputt, welt } = zurueckgerollteProduktion(t);
    const weitereDeploys = [...welt.weitereDeploys, ...spaetere(kaputt)];
    abgelehnt(await ohneCommitAusrollen(t, { ...welt, weitereDeploys }), new RegExp(`zurückgerollt.*${kaputt}.*neu starten.*Commit eintragen`));
  });
}

test("Ohne Commit bekommt Render keinen Auftrag, wenn die Produktion zurückgerollt und derselbe Stand danach neu ausgeliefert wurde", ZEITGRENZE, async (t) => {
  const { kaputt, welt } = zurueckgerollteProduktion(t);
  const rollback = { id: "dep-rollback", minute: VOR_DEM_LIVE_DEPLOY, commit: welt.live, trigger: "rollback", status: "deactivated" };
  const neuAusgeliefert = { ...welt, liveDeploys: { Hermes: { trigger: "manual" } }, weitereDeploys: [...welt.weitereDeploys, rollback] };
  abgelehnt(await ohneCommitAusrollen(t, neuAusgeliefert), new RegExp(`zurückgerollt.*${kaputt}.*neu starten.*Commit eintragen`));
});

test("Ohne Commit bekommt Render keinen Auftrag, wenn nur die Website zurückgerollt wurde", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const heil = github.stand();
  const live = github.commit();
  const neuester = github.commit();
  const liveDeploys = { "hermes-web": { commit: heil, trigger: "rollback" } };
  const weitereDeploys = [{ dienst: "hermes-web", id: "dep-webkaputt", minute: VOR_DEM_LIVE_DEPLOY, commit: live, trigger: "api", status: "deactivated" }];
  const ergebnis = await ohneCommitAusrollen(t, { github, live, liveDeploys, laeufe: [{ commit: neuester, art: "gruen" }], weitereDeploys });
  abgelehnt(ergebnis, new RegExp(`zurückgerollt.*${neuester}.*neu starten.*Commit eintragen`));
});

test("Nach einem Rollback wird ein eingetragener Commit ausgerollt", ZEITGRENZE, async (t) => {
  const { kaputt, welt } = zurueckgerollteProduktion(t);
  ausgerollt(await ausrollenStarten(t, { ...welt, commit: kaputt }), kaputt);
});

for (const [fall, rollback] of [
  ["seit dem letzten Rollback ein anderer Commit ausgerollt wurde", { minute: VOR_DEM_LIVE_DEPLOY, status: "deactivated" }],
  ["der letzte Rollback gescheitert ist", { minute: NACH_DEM_LIVE_DEPLOY, status: "update_failed" }],
]) {
  test(`Ohne Commit rollt der Ablauf den neuesten grün geprüften Commit aus, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const { github, live, aelter, neuester } = dreiStaende(t);
    const weitereDeploys = [{ id: "dep-rollback", commit: aelter, trigger: "rollback", ...rollback }];
    ausgerollt(await ohneCommitAusrollen(t, { github, live, laeufe: [{ commit: neuester, art: "gruen" }], weitereDeploys }), neuester);
  });
}

test("Ohne Commit rollt der Ablauf den neuesten grün geprüften Commit aus, wenn ein Rollback auf einen früheren Deploy des laufenden Commits gescheitert ist", ZEITGRENZE, async (t) => {
  const { github, live, neuester } = dreiStaende(t);
  const weitereDeploys = [{ id: "dep-rollback", minute: NACH_DEM_LIVE_DEPLOY, commit: live, trigger: "rollback", status: "update_failed" }];
  ausgerollt(await ohneCommitAusrollen(t, { github, live, laeufe: [{ commit: neuester, art: "gruen" }], weitereDeploys }), neuester);
});

for (const [haekchen, bestaetigt] of [
  ["mit gesetztem Häkchen", "true"],
  ["ohne Häkchen", "false"],
]) {
  test(`Ohne Commit hält eine löschende Migration ${haekchen} immer an, und das Protokoll nennt Dateien und Commit für den neuen Start`, ZEITGRENZE, async (t) => {
    const github = repositoryAufGithub(t);
    const live = github.stand();
    github.commit(TABELLE_WEG);
    const commit = github.commit(SPALTE_WEG);
    const ergebnis = await ohneCommitAusrollen(t, { github, live, laeufe: [{ commit, art: "gruen" }], zusatz: { LOESCHEN_BESTAETIGT: bestaetigt } });
    abgelehnt(ergebnis, /20270101110000_tabelle_weg\.sql/);
    assert.match(ergebnis.protokoll, /20270101120000_spalte_weg\.sql/);
    assert.match(ergebnis.protokoll, new RegExp(`neu starten mit Commit ${commit} und gesetztem Häkchen`));
  });
}

for (const [fall, eingabe] of [
  ["ein gekürzter Commit", "f45ad6513"],
  ["ein Zweigname", "master"],
  ["ein Leerzeichen", " "],
  ["ein Commit mit einem Zeichen zu viel", "a".repeat(41)],
]) {
  test(`Steht im Feld für den Commit ${fall}, bekommt Render keinen Auftrag, und das Protokoll sagt, was erlaubt ist`, ZEITGRENZE, async (t) => {
    const { github, live, neuester } = dreiStaende(t);
    abgelehnt(await ausrollenStarten(t, { github, live, commit: eingabe, laeufe: [{ commit: neuester, art: "gruen" }] }), /Commit.*40 Zeichen.*leer/);
  });
}

test("Nur beim Ausrollen darf der Commit fehlen: Der Bau von Staging lehnt einen leeren Commit weiter ab", () => {
  const { status, stdout } = spawnSync(process.execPath, ["tools/deploy-weg.mjs", "staging-bauen", "--commit", ""], { env: { PATH: process.env.PATH }, encoding: "utf8" });
  assert.match(stdout, /^Aufruf: /m);
  assert.equal(status, 1);
});
