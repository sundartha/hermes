import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { testschutzBefunde } from "../../tools/testschutz.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const DATEI = "tools/basis/selbstpruefung.json";
const BESTEHENDER_TEST = "test/werkzeuge/beispiel.test.js";
const ABSTAND_DER_ZEILEN = 100;
const ZWEI_STREICHUNGEN = 2;

const original = readFileSync(join(WURZEL, DATEI), "utf8");
const bestand = JSON.parse(original);

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function schreibe(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function zeileStreichen(text, eintrag) {
  const zeilen = text.split("\n");
  const treffer = zeilen.filter((zeile) => zeile.trim().replace(/,$/, "") === JSON.stringify(eintrag));
  assert.equal(treffer.length, 1, `${eintrag} steht genau einmal als eigene Zeile in ${DATEI}`);
  return zeilen.filter((zeile) => zeile !== treffer[0]).join("\n");
}

function basisRepo() {
  const ordner = mkdtempSync(join(tmpdir(), "uhr-bestand-ratsche-"));
  git(ordner, "init", "-q", "-b", "basis");
  schreibe(ordner, ".gitignore", "node_modules\n");
  schreibe(ordner, DATEI, original);
  schreibe(ordner, BESTEHENDER_TEST, "import { test } from \"node:test\";\n\ntest(\"bleibt\", () => {});\n");
  symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
  git(ordner, "add", "--", ".");
  git(ordner, "commit", "-q", "-m", "basis");
  return { ordner, basis: git(ordner, "rev-parse", "HEAD") };
}

function kette(ordner, name, eintrag) {
  git(ordner, "checkout", "-q", "-b", name, "basis");
  schreibe(ordner, DATEI, zeileStreichen(original, eintrag));
  git(ordner, "commit", "-q", "-am", name);
  return git(ordner, "rev-parse", "HEAD");
}

function bestaendeGruen(ordner, basis) {
  const lauf = spawnSync("node", [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
  return { gruen: lauf.status === 0, text: `${lauf.stdout}${lauf.stderr}` };
}

function testschutzIn(ordner, basis, kopf) {
  const cwd = process.cwd();
  process.chdir(ordner);
  try {
    return testschutzBefunde(basis, kopf);
  } finally {
    process.chdir(cwd);
  }
}

function doppelte(liste) {
  return liste.filter((eintrag, stelle) => liste.indexOf(eintrag) !== stelle);
}

test("uhr-bestand-ratsche: zwei Ketten streichen auf derselben Basis weit auseinanderliegende Zeilen, der Merge gelingt ohne Konflikt und behält beide Streichungen", () => {
  const ersterEintrag = bestand.uhrTestsBestand[0];
  const spaeterEintrag = bestand.uhrTestsBestand[ABSTAND_DER_ZEILEN];
  const { ordner, basis } = basisRepo();
  try {
    kette(ordner, "kette-a", ersterEintrag);
    kette(ordner, "kette-b", spaeterEintrag);
    git(ordner, "checkout", "-q", "kette-a");
    const merge = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "kette-b"], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
    assert.equal(merge.status, 0, `der Merge zweier Streichungen muss ohne Konflikt gelingen: ${merge.stdout}${merge.stderr}`);
    const kopf = git(ordner, "rev-parse", "HEAD");
    const ergebnis = JSON.parse(readFileSync(join(ordner, DATEI), "utf8"));
    assert.equal(ergebnis.uhrTestsBestand.includes(ersterEintrag), false, `${ersterEintrag} muss nach dem Merge fehlen`);
    assert.equal(ergebnis.uhrTestsBestand.includes(spaeterEintrag), false, `${spaeterEintrag} muss nach dem Merge fehlen`);
    assert.equal(ergebnis.uhrTestsBestand.length, bestand.uhrTestsBestand.length - ZWEI_STREICHUNGEN);
    const pruefung = bestaendeGruen(ordner, basis);
    assert.equal(pruefung.gruen, true, `die Bestandsprüfung muss nach dem Merge grün sein: ${pruefung.text}`);
    assert.deepEqual(testschutzIn(ordner, basis, kopf), [], "zwei gestrichene Zeilen in tools/basis dürfen keinen Testschutz-Befund ergeben");
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
});

test("uhr-bestand-ratsche: Gegenprobe, eine geänderte Zeile in einem bestehenden Test unter test/ ergibt einen Testschutz-Befund", () => {
  const { ordner, basis } = basisRepo();
  try {
    git(ordner, "checkout", "-q", "-b", "kette-test", "basis");
    schreibe(ordner, BESTEHENDER_TEST, "import { test } from \"node:test\";\n\ntest(\"geändert\", () => {});\n");
    git(ordner, "commit", "-q", "-am", "test geändert");
    const befunde = testschutzIn(ordner, basis, git(ordner, "rev-parse", "HEAD"));
    assert.equal(befunde.length, 1, "eine geänderte Zeile in einem bestehenden Test muss der Testschutz melden");
    assert.match(befunde[0], /test\/werkzeuge\/beispiel\.test\.js: 1 bestehende Zeilen geändert oder entfernt/);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
});

const EINZELNE_STREICHUNGEN = [bestand.uhrTestsBestand[0], "test/helpers/uhr-festlegen.mjs", "test/helpers.js"];

for (const eintrag of EINZELNE_STREICHUNGEN) {
  test(`uhr-bestand-ratsche: eine Kette streicht nur ${eintrag} aus uhrTestsBestand, Bestandsprüfung und Testschutz bleiben grün`, (t) => {
    if (!bestand.uhrTestsBestand.includes(eintrag)) {
      t.skip(`${eintrag} ist schon gestrichen`);
      return;
    }
    const { ordner, basis } = basisRepo();
    try {
      const kopf = kette(ordner, "kette", eintrag);
      const gestrichen = JSON.parse(readFileSync(join(ordner, DATEI), "utf8"));
      assert.equal(gestrichen.uhrTestsBestand.includes(eintrag), false);
      assert.deepEqual(doppelte(gestrichen.uhrTestsBestand), []);
      assert.deepEqual(git(ordner, "diff", "--name-only", basis, kopf).split("\n"), [DATEI]);
      const pruefung = bestaendeGruen(ordner, basis);
      assert.equal(pruefung.gruen, true, `das Streichen von ${eintrag} muss die Bestandsprüfung grün lassen: ${pruefung.text}`);
      assert.deepEqual(testschutzIn(ordner, basis, kopf), []);
    } finally {
      rmSync(ordner, { recursive: true, force: true });
    }
  });
}
