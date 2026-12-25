import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { runnerUmgebung } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WERKZEUG = resolve(WURZEL, "tools/testverteilung.mjs");
const PRUEFEN = resolve(WURZEL, "tools/pruefen.mjs");
const ZEITGRENZE_MS = 120_000;
const MUSTER = "maschine/**/*.test.mjs erweiterung/test/*.test.js";
const HOECHSTENS_TEILE = 8;
const MEHR_DATEIEN_ALS_TEILE = 20;
const GRUENE_DATEI = 'import { test } from "node:test";\ntest("gruen", () => {});\n';

const ordner = [];
after(() => {
  for (const pfad of ordner) rmSync(pfad, { recursive: true, force: true });
});

function sauberesUmfeld() {
  return runnerUmgebung();
}

function repo(dateien) {
  const pfad = mkdtempSync(join(tmpdir(), "testverteilung-aufruf-"));
  ordner.push(pfad);
  for (const [datei, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(pfad, datei)), { recursive: true });
    writeFileSync(join(pfad, datei), inhalt);
  }
  execFileSync("git", ["init", "-q"], { cwd: pfad, env: sauberesUmfeld() });
  execFileSync("git", ["add", "-A"], { cwd: pfad, env: sauberesUmfeld() });
  return pfad;
}

async function werkzeug(argumente, { cwd, muster }) {
  const lauf = await skriptLauf(`testverteilung.mjs ${argumente[0]}`, [process.execPath, WERKZEUG, ...argumente], { cwd, env: { ...sauberesUmfeld(), TESTDATEIEN_MUSTER: muster } });
  return { status: lauf.status, ausgabe: lauf.stdout, fehler: lauf.stderr };
}

test("liste mit TESTDATEIEN_MUSTER nennt genau die Testdateien des Musters im aufrufenden Repo, auch ohne Ordner test/", { timeout: ZEITGRENZE_MS }, async () => {
  const pfad = repo({ "maschine/a/x.test.mjs": "", "maschine/y.test.mjs": "", "erweiterung/test/z.test.js": "", "erweiterung/w.test.js": "", "maschine/hilfe.mjs": "" });
  const lauf = await werkzeug(["liste"], { cwd: pfad, muster: MUSTER });
  assert.equal(lauf.status, 0, `liste endet mit 0 ohne Aufruf von widget-browser; stderr: ${lauf.fehler}`);
  const zeilen = lauf.ausgabe.split("\n");
  const liste = zeilen.filter(Boolean).sort();
  assert.deepEqual(liste, ["erweiterung/test/z.test.js", "maschine/a/x.test.mjs", "maschine/y.test.mjs"], "Genau die Testdateien, die das Muster trifft");
});

test("verteilen mit TESTDATEIEN_MUSTER und --teile 8 verteilt alle Treffer auf höchstens 8 Teile; ein Muster ohne Treffer ist rot und meldet keine Teile", { timeout: ZEITGRENZE_MS }, async () => {
  const dateien = Object.fromEntries(Array.from({ length: MEHR_DATEIEN_ALS_TEILE }, (leer, nummer) => [`maschine/teil-${nummer}.test.mjs`, ""]));
  const pfad = repo({ ...dateien, "README.md": "" });
  const ausgabe = join(pfad, "..", `${pfad.split("/").pop()}-ausgabe`);
  ordner.push(ausgabe);
  const lauf = await werkzeug(["verteilen", "--teile", String(HOECHSTENS_TEILE), "--ausgabe", ausgabe], { cwd: pfad, muster: "maschine/**/*.test.mjs" });
  assert.equal(lauf.status, 0, `verteilen endet mit 0; stderr: ${lauf.fehler}`);
  const text = existsSync(ausgabe) ? readFileSync(ausgabe, "utf8") : "";
  const teile = JSON.parse(/^teile=(.*)$/m.exec(text)?.[1] ?? "[]");
  const verteilung = JSON.parse(/^verteilung=(.*)$/m.exec(text)?.[1] ?? "[]");
  assert.equal(teile.length, HOECHSTENS_TEILE, `${MEHR_DATEIEN_ALS_TEILE} Dateien verteilen sich auf ${HOECHSTENS_TEILE} Teile`);
  assert.deepEqual(verteilung.flat().sort(), Object.keys(dateien).sort(), "Jede Testdatei des Musters steht in genau einem Teil");
  const leer = join(pfad, "..", `${pfad.split("/").pop()}-leer`);
  ordner.push(leer);
  const ohneTreffer = await werkzeug(["verteilen", "--ausgabe", leer], { cwd: pfad, muster: "nirgends/**/*.test.mjs" });
  assert.notEqual(ohneTreffer.status, 0, "Ein Muster ohne Treffer macht verteilen rot");
  assert.doesNotMatch(existsSync(leer) ? readFileSync(leer, "utf8") : "", /^teile=/m, "Ohne Treffer schreibt verteilen keine Ausgabe teile=");
});

test("testverteilung.mjs ist ein Dauer-Reporter für node --test: je Testdatei die Dauer in Millisekunden, Pfade relativ zum Arbeitsordner", { timeout: ZEITGRENZE_MS }, async () => {
  const pfad = repo({ "maschine/a.test.mjs": GRUENE_DATEI, "maschine/b.test.mjs": GRUENE_DATEI });
  const ziel = join(pfad, "dauer.json");
  const lauf = await skriptLauf("node --test mit Dauer-Reporter", [process.execPath, "--test", `--test-reporter=${WERKZEUG}`, `--test-reporter-destination=${ziel}`, "maschine/a.test.mjs", "maschine/b.test.mjs"], { cwd: pfad, env: sauberesUmfeld() });
  assert.equal(lauf.status, 0, `Der Lauf mit dem Reporter ist bei grünen Tests grün; stderr: ${lauf.stderr}`);
  const dauern = existsSync(ziel) ? JSON.parse(readFileSync(ziel, "utf8")) : {};
  assert.deepEqual(Object.keys(dauern).sort(), ["maschine/a.test.mjs", "maschine/b.test.mjs"], "Die Dauern nennen genau die zwei Testdateien relativ zum Arbeitsordner");
  for (const dauer of Object.values(dauern)) assert.ok(Number.isFinite(dauer) && dauer >= 0, `Jede Dauer ist eine Zahl ≥ 0, erhalten ${dauer}`);
});

test("testverteilung.mjs und pruefen.mjs lassen sich ohne process.argv[1] laden", { timeout: ZEITGRENZE_MS }, async () => {
  for (const datei of [WERKZEUG, PRUEFEN]) {
    const lauf = await skriptLauf(`Laden von ${datei}`, [process.execPath, "--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(datei).href)});`], { cwd: WURZEL, env: sauberesUmfeld() });
    assert.equal(lauf.status, 0, `${datei} lädt ohne process.argv[1]; stderr: ${lauf.stderr}`);
  }
});
