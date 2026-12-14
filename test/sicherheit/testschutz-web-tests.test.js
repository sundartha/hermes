import assert from "node:assert/strict";
import { test } from "node:test";

import { APP_AUTOR, APP_LOGIN, TEST_COMMIT_TITEL, gitStand } from "../helpers/testschutz-test-commit-stand.mjs";
import { testschutzUrteil } from "../../tools/testschutz.mjs";

const ARBEITSVERZEICHNIS = process.cwd();
const API = "apps/web/test/api.test.js";
const AGENT_READY = "apps/web/test/agent-ready.test.js";
const KONTRAST = "apps/web/test/kontrast.js";
const QUELLE = "src/x.js";
const ALT = "erwartung alt\nzweite\n";
const NEU = "erwartung neu\nzweite\n";

async function mitStand(pruefung) {
  const stand = gitStand();
  try {
    return await pruefung(stand);
  } finally {
    stand.aufraeumen();
  }
}

function kopfVon(stand) {
  return stand.git("rev-parse", "HEAD");
}

function laufMitBasis(stand, basisDateien, kopfDateien) {
  const basis = stand.commit(basisDateien, { titel: "basis" });
  stand.commit(kopfDateien);
  return stand.testschutz({ basis, kopf: kopfVon(stand) });
}

async function urteilIn(stand, basis) {
  process.chdir(stand.ordner);
  try {
    return await testschutzUrteil(basis, kopfVon(stand), () => APP_LOGIN);
  } finally {
    process.chdir(ARBEITSVERZEICHNIS);
  }
}

function mitTestCommit(stand) {
  const basis = stand.commit({ [AGENT_READY]: ALT, [KONTRAST]: ALT, [QUELLE]: "x1\n" }, { titel: "basis" });
  stand.commit({ [AGENT_READY]: NEU }, { titel: TEST_COMMIT_TITEL, autor: APP_AUTOR });
  stand.commit({ [QUELLE]: "x2\n" });
  return basis;
}

test("Bau schwächt eine Erwartung in apps/web/test/api.test.js ohne Test-Commit: Job rot, die entfernte Zeile steht in Ausgabe und Zusammenfassung", async () => {
  await mitStand((stand) => {
    const lauf = laufMitBasis(stand, { [API]: ALT }, { [API]: NEU });
    assert.equal(lauf.status, 1, `Eine geänderte Zeile in einem bestehenden Webseiten-Test ohne Test-Commit macht den Testschutz rot:\n${lauf.ausgabe}`);
    for (const text of [lauf.ausgabe, lauf.zusammenfassung]) {
      assert.match(text, /apps\/web\/test\/api\.test\.js: 1 bestehende Zeilen geändert oder entfernt/);
      assert.match(text, /`erwartung alt`/);
    }
  });
});

test("Bau löscht eine bestehende Datei unter apps/web/test ohne Test-Commit: Job rot mit Befund gelöscht", async () => {
  await mitStand((stand) => {
    const lauf = laufMitBasis(stand, { [API]: ALT, [QUELLE]: "x1\n" }, { [API]: null });
    assert.equal(lauf.status, 1, `Eine gelöschte Webseiten-Testdatei ohne Test-Commit macht den Testschutz rot:\n${lauf.ausgabe}`);
    assert.match(lauf.ausgabe, /apps\/web\/test\/api\.test\.js: bestehende Testdatei gelöscht/);
  });
});

for (const [fall, kopfDateien] of [
  ["bestehende Datei nur ergänzt", { [API]: `${ALT}ergaenzt\n` }],
  ["neue Datei angelegt", { "apps/web/test/neu.test.js": "neu\n" }],
]) {
  test(`apps/web/test: ${fall}: Job grün, bestehende Tests nur ergänzt`, async () => {
    await mitStand((stand) => {
      const lauf = laufMitBasis(stand, { [API]: ALT }, kopfDateien);
      assert.equal(lauf.status, 0, lauf.ausgabe);
      assert.match(lauf.ausgabe, /Testschutz: bestehende Tests nur ergänzt\./);
    });
  });
}

for (const pfad of ["apps/web/src/seite.js", "apps/web/tests/a.test.js", "x/apps/web/test/a.test.js"]) {
  test(`Änderung an ${pfad} außerhalb von apps/web/test/: kein Befund, Job grün`, async () => {
    await mitStand((stand) => {
      const lauf = laufMitBasis(stand, { [pfad]: ALT }, { [pfad]: null });
      assert.equal(lauf.status, 0, lauf.ausgabe);
      assert.match(lauf.ausgabe, /Testschutz: bestehende Tests nur ergänzt\./);
    });
  });
}

test("Testschritt stellt apps/web/test/agent-ready.test.js im Test-Commit um, Bau ändert nur Code, PR der App: nicht rot, Übersicht nennt die Datei", async () => {
  await mitStand(async (stand) => {
    const basis = mitTestCommit(stand);
    const ergebnis = await urteilIn(stand, basis);
    assert.equal(ergebnis.rot, false, `Der gültige Test-Commit deckt die Änderung unter apps/web/test/:\n${ergebnis.text}`);
    assert.ok(ergebnis.text.includes(`${AGENT_READY}: 1 bestehende Zeilen geändert oder entfernt`), `Die Übersicht listet die geänderte Webseiten-Testdatei:\n${ergebnis.text}`);
  });
});

test("Bau ändert apps/web/test/agent-ready.test.js nach dem Test-Commit: rot, weicht vom Stand des Test-Commits ab", async () => {
  await mitStand(async (stand) => {
    const basis = mitTestCommit(stand);
    stand.commit({ [AGENT_READY]: "erwartung bau\nzweite\n" });
    const ergebnis = await urteilIn(stand, basis);
    assert.equal(ergebnis.rot, true, `Ein Kopf, der vom Stand des Test-Commits abweicht, bleibt rot:\n${ergebnis.text}`);
    assert.match(ergebnis.text, /apps\/web\/test\/agent-ready\.test\.js: weicht vom Stand des Test-Commits ab/);
  });
});

test("Bau ändert die Hilfe apps/web/test/kontrast.js nach dem Test-Commit: Job rot", async () => {
  await mitStand((stand) => {
    const basis = mitTestCommit(stand);
    stand.commit({ [KONTRAST]: "erwartung bau\nzweite\n" });
    const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
    assert.equal(lauf.status, 1, `Eine geänderte Testhilfe unter apps/web/test/, die der Test-Commit nicht geändert hat, macht den Testschutz rot:\n${lauf.ausgabe}`);
    assert.match(lauf.ausgabe, /apps\/web\/test\/kontrast\.js/);
  });
});
