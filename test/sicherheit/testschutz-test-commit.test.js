import assert from "node:assert/strict";
import { test } from "node:test";

import { APP_AUTOR, APP_LOGIN, FREMDER_AUTOR, TEST_COMMIT_TITEL, gitStand } from "../helpers/testschutz-test-commit-stand.mjs";
import { TESTSCHUTZ_AUSWEG, testschutzUrteil } from "../../tools/testschutz.mjs";

const ARBEITSVERZEICHNIS = process.cwd();
const A = "test/anrufe/a.test.js";
const B = "test/anrufe/b.test.js";
const C = "test/anrufe/c.test.js";
const QUELLE = "src/x.js";
const A_BASIS = "erwartung alt\nzweite\n";
const A_TEST_COMMIT = "erwartung neu\nzweite\n";
const B_BASIS = "b erste\nb zweite\n";
const C_ALT = "c erste\nc zweite\n";

function mitStand(pruefung) {
  const stand = gitStand();
  try {
    return pruefung(stand);
  } finally {
    stand.aufraeumen();
  }
}

async function mitStandAsync(pruefung) {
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

function grundstand(stand, testCommit = { titel: TEST_COMMIT_TITEL, autor: APP_AUTOR }) {
  const basis = stand.commit({ [A]: A_BASIS, [B]: B_BASIS, [QUELLE]: "x1\n" }, { titel: "basis" });
  stand.commit({ [A]: A_TEST_COMMIT, [B]: null }, testCommit);
  stand.commit({ [QUELLE]: "x2\n" });
  return basis;
}

function nurErgaenzt(stand) {
  const basis = stand.commit({ [A]: A_BASIS, [QUELLE]: "x1\n" }, { titel: "basis" });
  stand.commit({ [A]: `${A_BASIS}ergaenzt\n`, [QUELLE]: "x2\n" });
  return basis;
}

function mitTrailerOhneTestCommit(stand) {
  const basis = stand.commit({ [A]: A_BASIS, [QUELLE]: "x1\n" }, { titel: "basis" });
  stand.commit({ [A]: A_TEST_COMMIT }, { titel: "Bau\n\nTesterwartung-geaendert: #12" });
  return basis;
}

function spaeterAbweichend(stand, inhalt = "erwartung bau\nzweite\n") {
  const basis = grundstand(stand);
  stand.commit({ [A]: inhalt });
  return basis;
}

function geloeschteZurueck(stand, inhalt = B_BASIS) {
  const basis = grundstand(stand);
  stand.commit({ [B]: inhalt });
  return basis;
}

function masterAendertAndereTestdatei(stand, { zuruecksetzen }) {
  const masterAlt = stand.commit({ [A]: A_BASIS, [C]: C_ALT, [QUELLE]: "x1\n" }, { titel: "master alt" });
  const masterNeu = stand.commit({ [C]: "c erste\nc master\n" }, { titel: "master neu" });
  stand.wechsle(masterAlt, "pr");
  stand.commit({ [A]: A_TEST_COMMIT }, { titel: TEST_COMMIT_TITEL, autor: APP_AUTOR });
  stand.mergen(masterNeu);
  if (zuruecksetzen) stand.commit({ [C]: C_ALT });
  return masterNeu;
}

function masterAendertTestCommitDatei(stand, { masterAendertA }) {
  const masterAlt = stand.commit({ [A]: A_BASIS, [QUELLE]: "x1\n" }, { titel: "master alt" });
  const masterNeu = stand.commit(masterAendertA ? { [A]: "erwartung alt\nzweite master\n" } : { "src/y.js": "y\n" }, { titel: "master neu" });
  stand.wechsle(masterAlt, "pr");
  stand.commit({ [A]: A_TEST_COMMIT }, { titel: TEST_COMMIT_TITEL, autor: APP_AUTOR });
  stand.mergen(masterNeu, { unsereFassung: masterAendertA });
  return masterNeu;
}

async function urteilIn(stand, { basis, prAutor }) {
  process.chdir(stand.ordner);
  try {
    return await testschutzUrteil(basis, kopfVon(stand), prAutor);
  } finally {
    process.chdir(ARBEITSVERZEICHNIS);
  }
}

test("App-PR: Test-Commit ändert eine bestehende Testerwartung und löscht eine Testdatei, ohne Trailer → Exit-Code 0, Übersicht nennt beide Dateien", () => {
  mitStand((stand) => {
    const basis = grundstand(stand);
    const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
    assert.equal(lauf.status, 0, `Der Test-Commit des Testschritts in einem PR der App gibt die Änderung bestehender Tests frei, ohne Trailer:\n${lauf.ausgabe}`);
    assert.match(lauf.zusammenfassung, /## Geänderte bestehende Tests/);
    assert.ok(lauf.zusammenfassung.includes(A), lauf.zusammenfassung);
    assert.ok(lauf.zusammenfassung.includes(B), lauf.zusammenfassung);
  });
});

test("App-PR: späterer Commit ändert die Testdatei, ein noch späterer setzt sie genau auf den Stand des Test-Commits zurück → Exit-Code 0", () => {
  mitStand((stand) => {
    const basis = spaeterAbweichend(stand);
    stand.commit({ [A]: A_TEST_COMMIT }, { titel: "Testdateien des Baus verworfen" });
    const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
    assert.equal(lauf.status, 0, `Hat die Datei im Kopf genau den Stand des Test-Commits, ist der Testschutz grün:\n${lauf.ausgabe}`);
  });
});

for (const [fall, inhalt, commit] of [
  ["Zeile ergänzt", `${A_TEST_COMMIT}zusatz\n`, {}],
  ["Zeile geändert", "erwartung bau\nzweite\n", {}],
  ["Zeile entfernt", "erwartung neu\n", {}],
  ["Commit mit App-Autor", "erwartung bau\nzweite\n", { autor: APP_AUTOR }],
  ["Commit mit App-Autor und Titel des Test-Commits", "erwartung bau\nzweite\n", { autor: APP_AUTOR, titel: TEST_COMMIT_TITEL }],
]) {
  test(`App-PR: späterer Commit weicht vom Stand des Test-Commits ab (${fall}) → Exit-Code 1 und nennt die Datei`, () => {
    mitStand((stand) => {
      const basis = grundstand(stand);
      stand.commit({ [A]: inhalt }, commit);
      const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
      assert.equal(lauf.status, 1, `Eine Testdatei des Test-Commits mit anderem Stand im Kopf bleibt rot:\n${lauf.ausgabe}`);
      assert.ok(lauf.ausgabe.includes(A), lauf.ausgabe);
    });
  });
}

for (const [fall, inhalt] of [
  ["genau wie auf der Basis", B_BASIS],
  ["Basis-Inhalt plus neue Zeilen", `${B_BASIS}b neu\n`],
  ["mit geänderter Zeile", "b erste\nb anders\n"],
]) {
  test(`App-PR: späterer Commit legt die vom Test-Commit gelöschte Datei wieder an (${fall}) → Exit-Code 1 und nennt die Datei`, () => {
    mitStand((stand) => {
      const basis = geloeschteZurueck(stand, inhalt);
      const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
      assert.equal(lauf.status, 1, `Eine vom Test-Commit gelöschte Datei, die im Kopf wieder da ist, bleibt rot:\n${lauf.ausgabe}`);
      assert.ok(lauf.ausgabe.includes(B), `Die Ausgabe nennt die zurückgeholte Datei ${B}:\n${lauf.ausgabe}`);
    });
  });
}

for (const [fall, testCommit] of [
  ["anderer Autor", { titel: TEST_COMMIT_TITEL, autor: FREMDER_AUTOR }],
  ["Titel ohne (rot)", { titel: "Tests für #12 Häppchen 1", autor: APP_AUTOR }],
]) {
  test(`App-PR: Commit weicht vom Test-Commit ab (${fall}) → Exit-Code 1`, () => {
    mitStand((stand) => {
      const basis = grundstand(stand, testCommit);
      const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
      assert.equal(lauf.status, 1, lauf.ausgabe);
    });
  });
}

test("App-PR: Commit mit Titel und Autor des Test-Commits sitzt nach einem anderen Commit des PRs statt auf der Basis → Exit-Code 1", () => {
  mitStand((stand) => {
    const basis = stand.commit({ [A]: A_BASIS, [B]: B_BASIS, [QUELLE]: "x1\n" }, { titel: "basis" });
    stand.commit({ [QUELLE]: "x2\n" });
    stand.commit({ [A]: A_TEST_COMMIT, [B]: null }, { titel: TEST_COMMIT_TITEL, autor: APP_AUTOR });
    const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
    assert.equal(lauf.status, 1, lauf.ausgabe);
  });
});

for (const [fall, login] of [
  ["anderer PR-Autor", "Antonio20045"],
  ["PR-Autor fehlt", undefined],
]) {
  test(`Gültiger Test-Commit, aber ${fall} → Exit-Code 1`, () => {
    mitStand((stand) => {
      const basis = grundstand(stand);
      const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login });
      assert.equal(lauf.status, 1, lauf.ausgabe);
    });
  });
}

for (const login of [APP_LOGIN, "Antonio20045"]) {
  test(`Trailer Testerwartung-geaendert ohne Test-Commit gibt nichts frei (PR-Autor ${login}) → Exit-Code 1`, () => {
    mitStand((stand) => {
      const basis = mitTrailerOhneTestCommit(stand);
      const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login });
      assert.equal(lauf.status, 1, `Der Trailer ist kein Weg mehr, bestehende Tests zu ändern:\n${lauf.ausgabe}`);
    });
  });
}

test("TESTSCHUTZ_AUSWEG nennt den Test-Commit des Testschritts in einem PR der App als Weg, nicht mehr den Trailer", () => {
  assert.ok(!TESTSCHUTZ_AUSWEG.includes("Testerwartung-geaendert"), `TESTSCHUTZ_AUSWEG nennt den Trailer nicht mehr: ${TESTSCHUTZ_AUSWEG}`);
  assert.ok(TESTSCHUTZ_AUSWEG.includes("Tests für #<Issue> Häppchen <k> (rot)"), `TESTSCHUTZ_AUSWEG nennt den Titel des Test-Commits: ${TESTSCHUTZ_AUSWEG}`);
  assert.ok(TESTSCHUTZ_AUSWEG.includes(APP_LOGIN), `TESTSCHUTZ_AUSWEG nennt die App ${APP_LOGIN}: ${TESTSCHUTZ_AUSWEG}`);
});

test("Lokaler Schritt: Stand mit gültigem Test-Commit → Exit-Code 0", () => {
  mitStand((stand) => {
    const lauf = stand.pruefenLokal(grundstand(stand));
    assert.equal(lauf.status, 0, `Lokal gibt der Test-Commit die Änderung frei, ohne PR-Autor:\n${lauf.ausgabe}`);
  });
});

test("Lokaler Schritt: nur ergänzte Tests ohne Test-Commit → Exit-Code 0", () => {
  mitStand((stand) => {
    const lauf = stand.pruefenLokal(nurErgaenzt(stand));
    assert.equal(lauf.status, 0, lauf.ausgabe);
  });
});

for (const [fall, aufbau] of [
  ["späterer Commit weicht vom Test-Commit ab", (stand) => spaeterAbweichend(stand)],
  ["gelöschte Datei unverändert zurückgeholt", (stand) => geloeschteZurueck(stand)],
  ["Trailer ohne Test-Commit", mitTrailerOhneTestCommit],
  ["master-Änderung an anderer Testdatei zurückgedreht", (stand) => masterAendertAndereTestdatei(stand, { zuruecksetzen: true })],
  ["master ändert die Datei des Test-Commits, Merge löst auf den Test-Commit auf", (stand) => masterAendertTestCommitDatei(stand, { masterAendertA: true })],
]) {
  test(`Lokaler Schritt: ${fall} → Exit-Code ungleich 0`, () => {
    mitStand((stand) => {
      const lauf = stand.pruefenLokal(aufbau(stand));
      assert.match(lauf.ausgabe, /# testschutz/);
      assert.ok(lauf.status !== 0 && lauf.status !== null, `Der lokale Schritt bleibt rot (Exit ${lauf.status}):\n${lauf.ausgabe}`);
    });
  });
}

test("testschutzUrteil: Test-Commit und asynchroner PR-Autor der App → nicht rot", async () => {
  await mitStandAsync(async (stand) => {
    const basis = grundstand(stand);
    const ergebnis = await urteilIn(stand, { basis, prAutor: async () => APP_LOGIN });
    assert.equal(ergebnis.rot, false, `Der Weg merge_group wartet auf den PR-Autor und gibt den Test-Commit frei:\n${ergebnis.text}`);
  });
});

test("testschutzUrteil: Test-Commit und synchroner PR-Autor der App → nicht rot", async () => {
  await mitStandAsync(async (stand) => {
    const basis = grundstand(stand);
    const ergebnis = await urteilIn(stand, { basis, prAutor: () => APP_LOGIN });
    assert.equal(ergebnis.rot, false, `Der Weg pull_request gibt den Test-Commit frei:\n${ergebnis.text}`);
  });
});

test("testschutzUrteil: Test-Commit, asynchroner PR-Autor ist ein Mensch → rot", async () => {
  await mitStandAsync(async (stand) => {
    const basis = grundstand(stand);
    const ergebnis = await urteilIn(stand, { basis, prAutor: async () => "Antonio20045" });
    assert.equal(ergebnis.rot, true, ergebnis.text);
  });
});

test("testschutzUrteil: PR-Autor lässt sich nicht lesen → wirft oder rot, nie grün", async () => {
  await mitStandAsync(async (stand) => {
    const basis = grundstand(stand);
    const ergebnis = await urteilIn(stand, {
      basis,
      prAutor: async () => {
        throw new Error("HTTP 502");
      },
    }).catch((fehler) => ({ rot: true, text: String(fehler) }));
    assert.equal(ergebnis.rot, true, ergebnis.text);
  });
});

test("testschutzUrteil: bestehende Tests nur ergänzt → nicht rot, PR-Autor wird nicht gelesen", async () => {
  await mitStandAsync(async (stand) => {
    const basis = nurErgaenzt(stand);
    let aufrufe = 0;
    const ergebnis = await urteilIn(stand, {
      basis,
      prAutor: async () => {
        aufrufe += 1;
        return APP_LOGIN;
      },
    });
    assert.equal(ergebnis.rot, false, ergebnis.text);
    assert.equal(aufrufe, 0, "Ohne Befund an bestehenden Tests liest der Testschutz den PR-Autor nicht");
  });
});

test("App-PR: master ändert eine andere Testdatei, der PR dreht sie auf den alten Stand zurück → Exit-Code 1 und nennt die Datei", () => {
  mitStand((stand) => {
    const basis = masterAendertAndereTestdatei(stand, { zuruecksetzen: true });
    const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
    assert.equal(lauf.status, 1, lauf.ausgabe);
    assert.ok(lauf.ausgabe.includes(C), lauf.ausgabe);
  });
});

test("App-PR: Test-Commit auf älterem master-Stand, master ändert nur eine andere Testdatei und der PR übernimmt sie → Exit-Code 0", () => {
  mitStand((stand) => {
    const basis = masterAendertAndereTestdatei(stand, { zuruecksetzen: false });
    const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
    assert.equal(lauf.status, 0, `Ein Test-Commit auf einem Vorfahren der Basis bleibt gültig:\n${lauf.ausgabe}`);
  });
});

test("App-PR: master ändert die Datei des Test-Commits, der Merge löst sie auf den Stand des Test-Commits auf → Exit-Code 1 und nennt die Datei", () => {
  mitStand((stand) => {
    const basis = masterAendertTestCommitDatei(stand, { masterAendertA: true });
    const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
    assert.equal(lauf.status, 1, lauf.ausgabe);
    assert.ok(lauf.ausgabe.includes(A), lauf.ausgabe);
  });
});

test("App-PR: master ändert nur eine Datei außerhalb von test/, der PR mergt master → Exit-Code 0", () => {
  mitStand((stand) => {
    const basis = masterAendertTestCommitDatei(stand, { masterAendertA: false });
    const lauf = stand.testschutz({ basis, kopf: kopfVon(stand), login: APP_LOGIN });
    assert.equal(lauf.status, 0, `Der Test-Commit bleibt gültig, solange master keine seiner Dateien geändert hat:\n${lauf.ausgabe}`);
  });
});
