import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { jsonNutzer, testBestand } from "../gemeinsam/json-speicher-nutzung.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const AUSWEG = "gegen Postgres schreiben (starteHermesAufPglite in test/pg-helpers.js)";
const SPEICHER = ["..", "..", "src", "store.js"].join("/");
const NUTZER_QUELLE = 'import { startServer } from "../helpers.js";\n\nawait startServer();\n';
const NUTZER_GEAENDERT = 'import { startServer } from "../helpers.js";\n\nconst dienst = await startServer();\nawait dienst.close();\n';
const SPEICHER_QUELLE = `await import("${SPEICHER}");\n`;
const POSTGRES_QUELLE = 'import { starteHermesAufPglite } from "../pg-helpers.js";\n\nawait starteHermesAufPglite();\n';
const OHNE_SPEICHER = 'import { test } from "node:test";\n\ntest("bleibt", () => {});\n';
const ALT = "test/anrufe/alt.test.js";
const NEU = "test/anrufe/neu.test.js";
const UNBEKANNTE_BASIS = "gibt-es-nicht";

function gitUmgebung(zusatz = {}) {
  const umgebung = { ...process.env, ...zusatz };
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

function projekt(t, basisDateien) {
  const ordner = mkdtempSync(join(tmpdir(), "json-nutzer-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  git(ordner, "init", "-q", "-b", "basis");
  schreibe(ordner, ".gitignore", "node_modules\n");
  symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
  for (const [pfad, inhalt] of Object.entries(basisDateien)) schreibe(ordner, pfad, inhalt);
  git(ordner, "add", "--", ".");
  git(ordner, "commit", "-q", "-m", "basis");
  return { ordner, basis: git(ordner, "rev-parse", "HEAD") };
}

function standCommitten(ordner, { dateien = {}, geloescht = [], verschoben = [] }) {
  for (const [alt, neu] of verschoben) {
    mkdirSync(dirname(join(ordner, neu)), { recursive: true });
    git(ordner, "mv", alt, neu);
  }
  for (const pfad of geloescht) rmSync(join(ordner, pfad), { recursive: true, force: true });
  for (const [pfad, inhalt] of Object.entries(dateien)) schreibe(ordner, pfad, inhalt);
  git(ordner, "add", "-A", "--", ".");
  git(ordner, "commit", "-q", "--allow-empty", "-m", "stand");
}

function bestaende(ordner, basis, umgebung = gitUmgebung()) {
  const lauf = spawnSync(process.execPath, [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, env: umgebung, encoding: "utf8" });
  return { status: lauf.status, text: `${lauf.stdout}${lauf.stderr}` };
}

function pruefeNachStand(t, basisDateien, aenderung) {
  const { ordner, basis } = projekt(t, basisDateien);
  standCommitten(ordner, aenderung);
  return bestaende(ordner, basis);
}

function nurNodeUndGit(t) {
  const ordner = mkdtempSync(join(tmpdir(), "nur-node-und-git-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  symlinkSync(process.execPath, join(ordner, "node"));
  symlinkSync(join(git(WURZEL, "--exec-path"), "git"), join(ordner, "git"));
  return gitUmgebung({ PATH: ordner });
}

function assertRotMitNeuem(ergebnis, neu, bekannt = []) {
  assert.notEqual(ergebnis.status, 0, `ein neuer Nutzer des JSON-Speichers (${neu}) macht bestaende --basis rot:\n${ergebnis.text}`);
  assert.ok(ergebnis.text.includes(neu), `die Meldung nennt den neuen Nutzer ${neu}:\n${ergebnis.text}`);
  assert.ok(ergebnis.text.includes(AUSWEG), `die Meldung nennt den Postgres-Ausweg:\n${ergebnis.text}`);
  for (const pfad of bekannt) assert.equal(ergebnis.text.includes(pfad), false, `${pfad} war auf der Basis schon Nutzer und wird nicht genannt:\n${ergebnis.text}`);
}

function assertGruen(ergebnis) {
  assert.equal(ergebnis.status, 0, `bestaende --basis bleibt grün:\n${ergebnis.text}`);
  assert.equal(ergebnis.text.includes(AUSWEG), false, `keine Meldung der JSON-Prüfung:\n${ergebnis.text}`);
}

test("json-nutzer-nur-neue-rot: ein neuer Test, der startServer aufruft, macht bestaende rot und nennt Datei und Postgres-Ausweg", (t) => {
  const ergebnis = pruefeNachStand(t, { [ALT]: NUTZER_QUELLE }, { dateien: { [NEU]: NUTZER_QUELLE } });
  assertRotMitNeuem(ergebnis, NEU, [ALT]);
});

test("json-nutzer-nur-neue-rot: ein neuer Test, der den Speicher dynamisch importiert, macht bestaende rot", (t) => {
  const ergebnis = pruefeNachStand(t, { [ALT]: OHNE_SPEICHER }, { dateien: { [NEU]: SPEICHER_QUELLE } });
  assertRotMitNeuem(ergebnis, NEU);
});

test("json-nutzer-nur-neue-rot: fällt ein Nutzer weg und kommt ein anderer dazu, ist bestaende rot und nennt den neuen", (t) => {
  const ergebnis = pruefeNachStand(t, { [ALT]: NUTZER_QUELLE }, { geloescht: [ALT], dateien: { [NEU]: SPEICHER_QUELLE } });
  assertRotMitNeuem(ergebnis, NEU);
});

test("json-nutzer-nur-neue-rot: ein umbenannter Nutzer verdeckt keinen gleichzeitig neuen Nutzer", (t) => {
  const verschoben = "test/anrufe/x.test.js";
  const ergebnis = pruefeNachStand(t, { "test/x.test.js": NUTZER_QUELLE }, { verschoben: [["test/x.test.js", verschoben]], dateien: { [NEU]: SPEICHER_QUELLE } });
  assertRotMitNeuem(ergebnis, NEU, [verschoben]);
});

test("json-nutzer-nur-neue-rot: gleiche Nutzer bei einer Änderung an einer anderen Datei bleiben grün", (t) => {
  const ergebnis = pruefeNachStand(t, { [ALT]: NUTZER_QUELLE, "test/anrufe/b.test.js": OHNE_SPEICHER }, { dateien: { "test/anrufe/b.test.js": `${OHNE_SPEICHER}\n` } });
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: ein gelöschter Nutzer bleibt grün, ohne dass eine Datei geändert wird", (t) => {
  const ergebnis = pruefeNachStand(t, { [ALT]: NUTZER_QUELLE, "test/anrufe/b.test.js": NUTZER_QUELLE }, { geloescht: [ALT] });
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: ein auf Postgres umgestellter Test bleibt grün, ohne dass eine Datei geändert wird", (t) => {
  const ergebnis = pruefeNachStand(t, { "test/gemeinsam/x.test.js": NUTZER_QUELLE }, { dateien: { "test/gemeinsam/x.test.js": POSTGRES_QUELLE } });
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: ein committet verschobener Nutzer von test/x.test.js nach test/anrufe/x.test.js bleibt grün", (t) => {
  const ergebnis = pruefeNachStand(t, { "test/x.test.js": NUTZER_QUELLE }, { verschoben: [["test/x.test.js", "test/anrufe/x.test.js"]] });
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: ein committet umbenannter Nutzer von test/anrufe/alt.test.js nach test/anrufe/umbenannt.test.js bleibt grün", (t) => {
  const ergebnis = pruefeNachStand(t, { [ALT]: NUTZER_QUELLE }, { verschoben: [[ALT, "test/anrufe/umbenannt.test.js"]] });
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: ein committet umbenannter Nutzer von .js nach .ts in einen anderen Ordner bleibt grün", (t) => {
  const ergebnis = pruefeNachStand(t, { "test/gemeinsam/x.test.js": NUTZER_QUELLE }, { verschoben: [["test/gemeinsam/x.test.js", "test/anrufe/x.test.ts"]] });
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: ein bestehender Nutzer mit geändertem Inhalt ist nicht neu", (t) => {
  const ergebnis = pruefeNachStand(t, { [ALT]: NUTZER_QUELLE }, { dateien: { [ALT]: NUTZER_GEAENDERT } });
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: ohne Ordner test auf Basis und Stand bleibt bestaende grün, auch wenn nur node und git auf dem PATH liegen", (t) => {
  const { ordner, basis } = projekt(t, {});
  standCommitten(ordner, { dateien: { "README.md": "stand\n" } });
  const ergebnis = bestaende(ordner, basis, nurNodeUndGit(t));
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: hat die Basis keinen Ordner test und legt der Stand einen Nutzer an, ist bestaende rot", (t) => {
  const ergebnis = pruefeNachStand(t, { "README.md": "basis\n" }, { dateien: { [NEU]: NUTZER_QUELLE } });
  assertRotMitNeuem(ergebnis, NEU);
});

test("json-nutzer-nur-neue-rot: hat der Stand keinen Ordner test mehr, meldet die JSON-Prüfung nichts", (t) => {
  const ergebnis = pruefeNachStand(t, { [ALT]: NUTZER_QUELLE, "README.md": "basis\n" }, { geloescht: ["test"] });
  assertGruen(ergebnis);
});

test("json-nutzer-nur-neue-rot: eine nicht lesbare Basis macht bestaende rot mit Meldung und meldet die Nutzer des Stands nicht als neu", (t) => {
  const { ordner } = projekt(t, { [ALT]: NUTZER_QUELLE });
  standCommitten(ordner, { dateien: { [NEU]: NUTZER_QUELLE } });
  const ergebnis = bestaende(ordner, UNBEKANNTE_BASIS);
  assert.notEqual(ergebnis.status, 0, `eine nicht lesbare Basis ist nie still grün:\n${ergebnis.text}`);
  assert.match(ergebnis.text, /Basis[^\n]*nicht[^\n]*(lesbar|gelesen)/i, "die Ausgabe sagt, dass die Basis nicht gelesen werden konnte");
  for (const pfad of [ALT, NEU]) assert.equal(ergebnis.text.includes(pfad), false, `${pfad} wird bei nicht lesbarer Basis nicht als neu gemeldet:\n${ergebnis.text}`);
});

test("json-nutzer-nur-neue-rot: weder diese Testdatei noch neue-tests-ohne-json-speicher ist ein Nutzer des JSON-Speichers", () => {
  const nutzer = jsonNutzer(testBestand(WURZEL));
  assert.equal(nutzer.includes("test/werkzeuge/json-nutzer-nur-neue-rot.test.js"), false);
  assert.equal(nutzer.includes("test/gemeinsam/neue-tests-ohne-json-speicher.test.js"), false);
});
