import assert from "node:assert/strict";
import { test } from "node:test";

import { TESTSCHUTZ_AUSWEG, zitatBelegt, zitatQuellen } from "../../tools/testschutz.mjs";

const SATZ = "Der Anrufer hört nach dem Offenlegungssatz die Begrüßung.";
const COMMIT = "2026-12-05T10:00:00Z";
const VORHER = "2026-12-05T09:00:00Z";
const NACHHER = "2026-12-05T11:00:00Z";
const PR_TEXT = `Teil von #7\n\n## Geänderte bestehende Testerwartung\n\n> ${SATZ}\n\n## Überlebende Mutanten\n\nkeine`;
const KOMMENTAR = { nummer: 7, text: `Plan\n${SATZ}\nEnde`, autor: "alice", zeit: VORHER };

function pruefe(angaben = {}) {
  return zitatBelegt({ prText: PR_TEXT, issues: [], kommentare: [KOMMENTAR], rechte: { alice: "write" }, ersterTestCommit: COMMIT, ...angaben });
}

test("Zitat im Kommentar mit Schreibrecht vor dem Commit belegt die Änderung", () => {
  assert.deepEqual(pruefe(), { belegt: true, nummer: 7 });
});

test("Zitat im Issue-Text zählt, Leerraum wird normalisiert", () => {
  const issue = { nummer: 7, text: "Absicht:   Der Anrufer hört nach dem\n  Offenlegungssatz die Begrüßung.", autor: "bob", zeit: VORHER };
  assert.deepEqual(pruefe({ issues: [issue], kommentare: [], rechte: { bob: "maintain" } }), { belegt: true, nummer: 7 });
});

test("Zitat mehrerer Zeilen wird zusammengesetzt", () => {
  const prText = `Refs #7\n## Geänderte bestehende Testerwartung\n> Der Anrufer hört nach dem\n> Offenlegungssatz die Begrüßung.\n`;
  assert.deepEqual(pruefe({ prText }), { belegt: true, nummer: 7 });
});

test("Closes und Refs verknüpfen ebenso", () => {
  assert.equal(pruefe({ prText: PR_TEXT.replace("Teil von", "Closes") }).belegt, true);
  assert.equal(pruefe({ prText: PR_TEXT.replace("Teil von", "Refs") }).belegt, true);
});

test("Bot-Autoren gelten ohne Schreibrecht-Eintrag", () => {
  for (const autor of ["sundartha-agent[bot]", "sundartha-pruefer[bot]"]) {
    assert.equal(pruefe({ kommentare: [{ ...KOMMENTAR, autor }], rechte: {} }).belegt, true);
  }
});

test("Zitat in keinem Text des Issues: Zitat nicht im Issue", () => {
  const ergebnis = pruefe({ kommentare: [{ ...KOMMENTAR, text: "etwas anderes" }] });
  assert.deepEqual(ergebnis, { belegt: false, grund: "Zitat nicht im Issue" });
});

test("Zitat nur in einem fremden Issue zählt nicht", () => {
  assert.equal(pruefe({ kommentare: [{ ...KOMMENTAR, nummer: 8 }] }).grund, "Zitat nicht im Issue");
});

test("PR-Text ohne Zitat-Abschnitt belegt nichts", () => {
  assert.equal(pruefe({ prText: "Teil von #7" }).grund, "Zitat nicht im Issue");
  assert.equal(pruefe({ prText: "Teil von #7\n## Geänderte bestehende Testerwartung\n\nkein Zitat" }).grund, "Zitat nicht im Issue");
});

test("Zitat außerhalb des Abschnitts zählt nicht", () => {
  const prText = `Teil von #7\n> ${SATZ}\n## Geänderte bestehende Testerwartung\nnichts\n`;
  assert.equal(pruefe({ prText }).grund, "Zitat nicht im Issue");
});

test("PR-Text ohne Verknüpfung: Issue nicht verknüpft", () => {
  assert.deepEqual(pruefe({ prText: `## Geänderte bestehende Testerwartung\n> ${SATZ}` }), { belegt: false, grund: "Issue nicht verknüpft" });
});

test("Kommentar nach dem Commit: Zitat jünger als der Commit", () => {
  const ergebnis = pruefe({ kommentare: [{ ...KOMMENTAR, zeit: NACHHER }] });
  assert.equal(ergebnis.belegt, false);
  assert.match(ergebnis.grund, /^Zitat jünger als der Commit/);
});

test("Kommentar genau zum Commit-Zeitpunkt ist nicht älter", () => {
  assert.match(pruefe({ kommentare: [{ ...KOMMENTAR, zeit: COMMIT }] }).grund, /^Zitat jünger als der Commit/);
});

test("Ein älterer Beleg genügt, auch wenn ein jüngerer daneben steht", () => {
  const jung = { ...KOMMENTAR, zeit: NACHHER };
  assert.equal(pruefe({ kommentare: [jung, KOMMENTAR] }).belegt, true);
});

test("Autor ohne Schreibrecht belegt nichts", () => {
  for (const rechte of [{ alice: "read" }, { alice: "triage" }, { alice: "none" }, {}]) {
    const ergebnis = pruefe({ rechte });
    assert.equal(ergebnis.belegt, false);
    assert.equal(ergebnis.grund, "Zitat nicht von einem Autor mit Schreibrecht");
  }
});

test("Bei zwei Quellen mit Zitat entscheidet die gültige", () => {
  const ohneRecht = { ...KOMMENTAR, autor: "mallory" };
  assert.equal(pruefe({ kommentare: [ohneRecht, KOMMENTAR], rechte: { alice: "admin", mallory: "read" } }).belegt, true);
});

test("Der Hinweis bei Rot nennt auch den Zitat-Weg", () => {
  assert.doesNotMatch(TESTSCHUTZ_AUSWEG, /verhalten-geaendert/, "Der Hinweis nennt nur den Zitat-Weg und nicht mehr das Label");
  assert.match(TESTSCHUTZ_AUSWEG, /Geänderte bestehende Testerwartung/);
});

test("Quellen: Issue-Text und Kommentare der verknüpften Issues werden gelesen", async () => {
  const aufrufe = [];
  const lesen = async (pfad) => {
    aufrufe.push(pfad);
    return { body: "Text", user: { login: "bob" }, updated_at: VORHER };
  };
  const seiten = async (pfad) => {
    aufrufe.push(pfad);
    return [{ body: "Kommentar", user: { login: "alice" }, updated_at: NACHHER }, { body: null, user: null, updated_at: VORHER }];
  };
  const quellen = await zitatQuellen("Refs #7 und Closes #9 und Teil von #7", lesen, seiten);
  assert.deepEqual(aufrufe, ["/issues/7", "/issues/7/comments", "/issues/9", "/issues/9/comments"]);
  assert.deepEqual(quellen.issues.map(({ nummer, text, autor, zeit }) => [nummer, text, autor, zeit]), [[7, "Text", "bob", VORHER], [9, "Text", "bob", VORHER]]);
  assert.deepEqual(quellen.kommentare[0], { nummer: 7, text: "Kommentar", autor: "alice", zeit: NACHHER });
  assert.deepEqual(quellen.kommentare[1], { nummer: 7, text: "", autor: undefined, zeit: VORHER });
});
