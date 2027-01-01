import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { runIn } from "../gemeinsam/umgebung.mjs";
import { ausrollenStarten, checkoutVonMaster, repositoryAufGithub } from "../helpers/github-fuer-ausrollen.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const ORDNER = "src/db/migrations";
const NEUE_TABELLE = { [`${ORDNER}/20270101100000_neue_tabelle.sql`]: "CREATE TABLE neu (id int);\n" };
const TABELLE_WEG = { [`${ORDNER}/20270101110000_tabelle_weg.sql`]: "DROP TABLE alt;\n" };
const SPALTE_WEG = { [`${ORDNER}/20270101120000_spalte_weg.sql`]: "ALTER TABLE anruf DROP COLUMN alt;\n" };
const UNBEKANNTER_COMMIT = "f".repeat(40);

function erlaubt({ exit, protokoll, auftraege }, commit) {
  assert.deepEqual(auftraege, [`Hermes: Deploy ${commit}`, `hermes-web: Deploy ${commit}`], protokoll);
  assert.equal(exit, 0, protokoll);
  assert.match(protokoll, new RegExp(`${commit}.*darf in die Produktion`));
}

function abgelehnt({ exit, protokoll, auftraege }, grund) {
  assert.match(protokoll, grund);
  assert.deepEqual(auftraege, [], protokoll);
  assert.doesNotMatch(protokoll, /darf in die Produktion/);
  assert.equal(exit, 1, protokoll);
}

test("Ein Commit auf master mit grünem Staging-Lauf und ohne löschende Migration darf in die Produktion", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit(NEUE_TABELLE);
  github.commit();
  erlaubt(await ausrollenStarten(t, { github, live, commit }), commit);
});

test("Der Commit, der schon live ist, darf noch einmal in die Produktion", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const commit = github.commit();
  erlaubt(await ausrollenStarten(t, { github, live: commit, commit }), commit);
});

test("Ein Commit außerhalb von master wird abgelehnt, auch wenn sein Staging-Lauf grün war", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  github.neuerZweig("nebenzweig", live);
  const commit = github.commit();
  github.wechsle("master");
  github.commit();
  abgelehnt(await ausrollenStarten(t, { github, live, commit }), /nicht auf master/);
});

test("Ein Commit, den GitHub nicht kennt, wird abgelehnt", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  abgelehnt(await ausrollenStarten(t, { github, live: github.stand(), commit: UNBEKANNTER_COMMIT }), /HTTP 404/);
});

test("Kennt GitHub den Commit der Produktion nicht, wird jeder Commit abgelehnt", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  abgelehnt(await ausrollenStarten(t, { github, live: UNBEKANNTER_COMMIT, commit: github.commit() }), /HTTP 404/);
});

for (const [was, githubGestoert] of [
  ["den Vergleich mit master", /\/compare\//],
  ["die Liste der Staging-Läufe", /\/staging\.yml\/runs$/],
  ["die Jobs des Staging-Laufs", /\/jobs$/],
]) {
  test(`Ein Commit wird abgelehnt, wenn GitHub ${was} nicht liefert`, ZEITGRENZE, async (t) => {
    const github = repositoryAufGithub(t);
    const live = github.stand();
    abgelehnt(await ausrollenStarten(t, { github, live, commit: github.commit(), githubGestoert }), /HTTP 500/);
  });
}

test("Ein Commit, dessen Staging-Lauf rot war, wird abgelehnt", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit();
  abgelehnt(await ausrollenStarten(t, { github, live, commit, laeufe: [{ commit, art: "rot" }] }), /Staging/);
});

test("Ein Commit ohne eigenen Staging-Lauf wird abgelehnt, auch wenn der Commit davor grün war", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const gepruefterCommit = github.commit();
  const commit = github.commit();
  abgelehnt(await ausrollenStarten(t, { github, live, commit, laeufe: [{ commit: gepruefterCommit, art: "gruen" }] }), /Staging/);
});

test("Ein Commit, der älter ist als die Produktion, wird abgelehnt und auf den Ablauf notfall verwiesen", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const commit = github.commit();
  const live = github.commit();
  abgelehnt(await ausrollenStarten(t, { github, live, commit }), /notfall/);
});

for (const [wie, zusatz] of [
  ["nicht gesetzt", {}],
  ["verneint", { LOESCHEN_BESTAETIGT: "false" }],
]) {
  test(`Löschende Migrationen halten den Commit auf und werden genannt, wenn die Bestätigung ${wie} ist`, ZEITGRENZE, async (t) => {
    const github = repositoryAufGithub(t);
    const live = github.stand();
    github.commit(TABELLE_WEG);
    github.commit(NEUE_TABELLE);
    const commit = github.commit(SPALTE_WEG);
    const ergebnis = await ausrollenStarten(t, { github, live, commit, zusatz });
    abgelehnt(ergebnis, /20270101110000_tabelle_weg\.sql/);
    assert.match(ergebnis.protokoll, /20270101120000_spalte_weg\.sql/);
    assert.doesNotMatch(ergebnis.protokoll, /neue_tabelle/);
    assert.match(ergebnis.protokoll, new RegExp(commit));
  });
}

test("Löschende Migrationen halten den Commit auch auf, wenn der Befehl aus einem Unterordner startet", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit(TABELLE_WEG);
  const startordner = join(checkoutVonMaster(t, github), "src");
  const ergebnis = await ausrollenStarten(t, { github, live, commit, startordner, zusatz: { GITHUB_WORKSPACE: undefined } });
  abgelehnt(ergebnis, /20270101110000_tabelle_weg\.sql/);
});

test("Mit bestätigter Löschung darf ein Commit mit löschender Migration in die Produktion", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit(TABELLE_WEG);
  erlaubt(await ausrollenStarten(t, { github, live, commit, zusatz: { LOESCHEN_BESTAETIGT: "true" } }), commit);
});

test("Eine löschende Migration, die schon live ist, hält keinen neueren Commit auf", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.commit(TABELLE_WEG);
  const commit = github.commit();
  erlaubt(await ausrollenStarten(t, { github, live, commit }), commit);
});

test("Steht der Live-Stand nicht auf master, hält eine löschende Migration von vor der Abzweigung nicht auf, und das Protokoll nennt den Stand, der ersetzt wird", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  github.neuerZweig("live", github.commit(TABELLE_WEG));
  const live = github.commit();
  github.wechsle("master");
  const commit = github.commit();
  const ergebnis = await ausrollenStarten(t, { github, live, commit });
  erlaubt(ergebnis, commit);
  assert.match(ergebnis.protokoll, new RegExp(`${live}.*nicht auf master.*ersetzt`));
});

test("Steht der Live-Stand nicht auf master, hält eine löschende Migration seit der Abzweigung auf", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  github.neuerZweig("live", github.stand());
  const live = github.commit();
  github.wechsle("master");
  const commit = github.commit(SPALTE_WEG);
  abgelehnt(await ausrollenStarten(t, { github, live, commit }), /20270101120000_spalte_weg\.sql/);
});

test("Eine neue Migration, deren Inhalt sich nicht lesen lässt, hält auf wie eine löschende", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit(NEUE_TABELLE);
  const checkout = checkoutVonMaster(t, github);
  const inhalt = runIn(checkout, "git", ["rev-parse", `${commit}:${ORDNER}/20270101100000_neue_tabelle.sql`]).stdout.trim();
  rmSync(join(checkout, ".git/objects", inhalt.slice(0, 2), inhalt.slice(2)));
  abgelehnt(await ausrollenStarten(t, { github, live, commit, checkout }), /20270101100000_neue_tabelle\.sql/);
});

test("Fehlt der Commit im ausgecheckten Repository, wird er abgelehnt, weil seine Migrationen nicht lesbar sind", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const checkout = checkoutVonMaster(t, github);
  abgelehnt(await ausrollenStarten(t, { github, live, commit: github.commit(), checkout }), /Migration/i);
});

test("Auf GitHub darf ein Commit in die Produktion, wenn ein Betreiber startet und der andere erneut startet", ZEITGRENZE, async (t) => {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit();
  const zusatz = { GITHUB_ACTIONS: "true", GITHUB_ACTOR: "Antonio20045", GITHUB_TRIGGERING_ACTOR: "jonas986" };
  erlaubt(await ausrollenStarten(t, { github, live, commit, zusatz }), commit);
});

for (const [wer, akteure] of [
  ["ein fremder Nutzer den Lauf startet", { GITHUB_ACTOR: "fremd", GITHUB_TRIGGERING_ACTOR: "fremd" }],
  ["ein fremder Nutzer den Lauf eines Betreibers erneut startet", { GITHUB_ACTOR: "Antonio20045", GITHUB_TRIGGERING_ACTOR: "fremd" }],
  ["ein Betreiber den Lauf eines fremden Nutzers erneut startet", { GITHUB_ACTOR: "fremd", GITHUB_TRIGGERING_ACTOR: "jonas986" }],
]) {
  test(`Auf GitHub wird ein Commit abgelehnt, wenn ${wer}`, ZEITGRENZE, async (t) => {
    const github = repositoryAufGithub(t);
    const live = github.stand();
    const zusatz = { GITHUB_ACTIONS: "true", ...akteure };
    abgelehnt(await ausrollenStarten(t, { github, live, commit: github.commit(), zusatz }), /Nutzer ohne Freigaberecht/);
  });
}
