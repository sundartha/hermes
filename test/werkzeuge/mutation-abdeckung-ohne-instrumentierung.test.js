import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { Instrumenter } from "@stryker-mutator/instrumenter";

const SCHUTZAUFRUF = /stryMutAct_\w+\("(\d+)"\)/g;

const QUELLE = [
  "export function gerufen(wert) {",
  "  return wert + 1;",
  "}",
  "export function nieGerufen(wert) {",
  "  return wert - 1;",
  "}",
  "export const ausdruck = (wert) => wert * 2;",
  "export const block = (wert) => {",
  "  return wert * 3;",
  "};",
  "export const asynchron = async (wert) => wert / 2;",
  "export const funktionsausdruck = function (wert) {",
  "  return wert % 2;",
  "};",
  "export function verzweigung(wert) {",
  "  if (wert > 0) {",
  '    return "positiv";',
  "  } else {",
  '    return "nicht positiv";',
  "  }",
  "}",
  "export function bedingung(wert) {",
  '  return wert > 0 ? "ja" : "nein";',
  "}",
  "export function logik(links, rechts) {",
  "  const und = links && rechts > 1;",
  "  const oder = links || rechts < 1;",
  "  const vorgabe = links ?? rechts + 1;",
  "  return [und, oder, vorgabe];",
  "}",
  "export function frueh(wert) {",
  '  if (wert) return "früh";',
  '  return "spät" + wert;',
  "}",
  "export function versuch(text) {",
  "  try {",
  "    return JSON.parse(text);",
  "  } catch {",
  '    return "kaputt";',
  "  }",
  "}",
  "export class Zaehler {",
  "  gerufen() {",
  "    return 1 + 1;",
  "  }",
  "  nie() {",
  "    return 2 - 1;",
  "  }",
  "}",
  "export function rueckruf(liste) {",
  "  return liste.map((eintrag) => eintrag + 1).filter((eintrag) => eintrag > 2);",
  "}",
  "",
].join("\n");

const QUELLE_TS = [
  "export function getypt(wert: number): string {",
  '  if (wert > 0) return "groß";',
  '  return "klein" + wert;',
  "}",
  "export function getyptNie(wert: number): number {",
  "  return wert * 4;",
  "}",
  "",
].join("\n");

const NIE_GELADEN = ["export function fremd(wert) {", "  return wert === 1 ? 2 : 3;", "}", ""].join("\n");

const QUELLEN = { "src/quelle.mjs": QUELLE, "src/getypt.ts": QUELLE_TS, "src/nie-geladen.mjs": NIE_GELADEN };

const TESTDATEIEN = {
  "nur-laden": ['import "../src/quelle.mjs";'],
  "einzelne-zweige": [
    'import * as quelle from "../src/quelle.mjs";',
    "quelle.gerufen(1);",
    "quelle.verzweigung(1);",
    "quelle.bedingung(1);",
    "quelle.logik(false, 2);",
    "quelle.frueh(true);",
    'quelle.versuch("1");',
    "new quelle.Zaehler().gerufen();",
    "quelle.rueckruf([]);",
  ],
  "alles-gerufen": [
    'import * as quelle from "../src/quelle.mjs";',
    "quelle.gerufen(1);",
    "quelle.nieGerufen(1);",
    "quelle.ausdruck(1);",
    "quelle.block(1);",
    "await quelle.asynchron(1);",
    "quelle.funktionsausdruck(1);",
    "quelle.verzweigung(-1);",
    "quelle.bedingung(-1);",
    "quelle.logik(true, 0);",
    "quelle.logik(null, 0);",
    "quelle.frueh(false);",
    'quelle.versuch("{");',
    "new quelle.Zaehler().nie();",
    "quelle.rueckruf([5]);",
  ],
  "getypt": ['import { getypt } from "../src/getypt.ts";', "getypt(1);"],
  "laedt-nichts": ["process.exitCode = 0;"],
};

const stumm = () => {};
const PROTOKOLL = { debug: stumm, info: stumm, warn: stumm, error: stumm, trace: stumm, fatal: stumm, isDebugEnabled: () => false, isTraceEnabled: () => false, isInfoEnabled: () => false, isWarnEnabled: () => false, isErrorEnabled: () => false, isFatalEnabled: () => false };

async function instrumentieren(quellen) {
  const dateien = Object.entries(quellen).map(([name, content]) => ({ name, content, mutate: true }));
  return new Instrumenter(PROTOKOLL).instrument(dateien, { plugins: null, excludedMutations: [], ignorers: [] });
}

function offsetAus(text, { line, column }) {
  const zeilen = text.split("\n").slice(0, line);
  return zeilen.reduce((summe, zeile) => summe + zeile.length + 1, 0) + column;
}

function stand(ordner, quellen) {
  mkdirSync(join(ordner, "src"), { recursive: true });
  mkdirSync(join(ordner, "test"), { recursive: true });
  writeFileSync(join(ordner, "package.json"), JSON.stringify({ type: "module" }));
  for (const [name, inhalt] of Object.entries(quellen)) writeFileSync(join(ordner, name), inhalt);
  for (const [name, zeilen] of Object.entries(TESTDATEIEN)) writeFileSync(join(ordner, `test/${name}.test.mjs`), [...zeilen, ""].join("\n"));
  return realpathSync(ordner);
}

function abdeckungJeTestdatei(ordner) {
  return Object.fromEntries(Object.keys(TESTDATEIEN).map((name) => {
    const ziel = join(ordner, "abdeckung", name);
    const lauf = spawnSync(process.execPath, [join(ordner, `test/${name}.test.mjs`)], { cwd: ordner, env: { PATH: process.env.PATH, NODE_V8_COVERAGE: ziel }, encoding: "utf8" });
    assert.equal(lauf.status, 0, lauf.stderr);
    return [name, readdirSync(ziel).map((datei) => JSON.parse(readFileSync(join(ziel, datei), "utf8")).result)];
  }));
}

function bisherAusgefuehrt(prozesse, ordner, instrumentiert) {
  const ausgefuehrt = new Set();
  for (const { name, content } of instrumentiert) {
    const adresse = pathToFileURL(join(ordner, name)).href;
    const erste = new Map([...content.matchAll(SCHUTZAUFRUF)].reverse().map(({ 1: kennung, index }) => [kennung, index]));
    const skripte = prozesse.flat().filter(({ url }) => url.replace(/[?#].*$/, "") === adresse);
    const luecke = (offset) => ({ ranges }) => ranges.some(({ count, startOffset, endOffset }) => count === 0 && startOffset <= offset && offset < endOffset);
    for (const [kennung, offset] of erste) if (skripte.some(({ functions }) => !functions.some(luecke(offset)))) ausgefuehrt.add(kennung);
  }
  return ausgefuehrt;
}

function stellenAus(mutanten, ordner) {
  return Object.fromEntries(mutanten.map(({ id, fileName, location }) => [id, { datei: join(ordner, fileName), offset: offsetAus(QUELLEN[fileName], location.start) }]));
}

async function neueZuordnung() {
  const werkzeug = await import("../../tools/pruefen.mjs");
  assert.equal(typeof werkzeug.ausgefuehrteStellen, "function", "tools/pruefen.mjs bietet ausgefuehrteStellen(prozesse, stellen): die Zuordnung Testdatei → Mutant aus der Abdeckung am unveränderten Code, Stellen als { [kennung]: { datei, offset } } mit dem Anfang des Mutanten in der unveränderten Datei");
  return werkzeug.ausgefuehrteStellen;
}

function mitOrdner(ablauf) {
  const ordner = mkdtempSync(join(tmpdir(), "abdeckung-ohne-instrumentierung-"));
  return ablauf(ordner).finally(() => rmSync(ordner, { recursive: true, force: true }));
}

test("Die Zuordnung aus der Abdeckung am unveränderten Code enthält je Testdatei jeden Mutanten, den die bisherige Messung am instrumentierten Code ihr zuordnet", () => mitOrdner(async (ordner) => {
  const ausgefuehrteStellen = await neueZuordnung();
  const { files, mutants } = await instrumentieren(QUELLEN);
  const instrumentiert = stand(join(ordner, "instrumentiert"), Object.fromEntries(files.map(({ name, content }) => [name, content])));
  const unveraendert = stand(join(ordner, "unveraendert"), QUELLEN);
  const bisher = abdeckungJeTestdatei(instrumentiert);
  const neu = abdeckungJeTestdatei(unveraendert);
  const stellen = stellenAus(mutants, unveraendert);
  const beschreibung = Object.fromEntries(mutants.map(({ id, fileName, mutatorName, location }) => [id, `${fileName}:${location.start.line + 1}:${location.start.column} ${mutatorName}`]));
  for (const name of Object.keys(TESTDATEIEN)) {
    const alt = bisherAusgefuehrt(bisher[name], instrumentiert, files);
    const jetzt = new Set(ausgefuehrteStellen(neu[name], stellen));
    const fehlend = [...alt].filter((kennung) => !jetzt.has(kennung)).map((kennung) => beschreibung[kennung]);
    assert.deepEqual(fehlend, [], `${name}: die neue Zuordnung muss jeden Mutanten enthalten, den die bisherige Messung zuordnet`);
  }
  assert.ok(bisherAusgefuehrt(bisher["einzelne-zweige"], instrumentiert, files).size < bisherAusgefuehrt(bisher["alles-gerufen"], instrumentiert, files).size, "die Fälle mit nur einem gelaufenen Zweig haben in der bisherigen Messung weniger Mutanten als der Lauf, der alles ruft");
  assert.equal(bisherAusgefuehrt(bisher["laedt-nichts"], instrumentiert, files).size, 0, "eine Testdatei, die keine Quelle lädt, hat bisher keinen Mutanten");
}));

test("Eine nie gerufene Pfeilfunktion auf Modulebene: der Mutant ArrowFunction gilt als ausgeführt, der Mutant ArithmeticOperator in ihrem Rumpf nicht", () => mitOrdner(async (ordner) => {
  const ausgefuehrteStellen = await neueZuordnung();
  const quelle = "export const cb = (y) => y * 2;\n";
  const { mutants } = await instrumentieren({ "src/cb.mjs": quelle });
  const wurzel = realpathSync(ordner);
  writeFileSync(join(wurzel, "package.json"), JSON.stringify({ type: "module" }));
  mkdirSync(join(wurzel, "src"));
  writeFileSync(join(wurzel, "src/cb.mjs"), quelle);
  writeFileSync(join(wurzel, "laedt.mjs"), 'import "./src/cb.mjs";\n');
  const ziel = join(wurzel, "abdeckung");
  assert.equal(spawnSync(process.execPath, [join(wurzel, "laedt.mjs")], { env: { PATH: process.env.PATH, NODE_V8_COVERAGE: ziel } }).status, 0);
  const prozesse = readdirSync(ziel).map((datei) => JSON.parse(readFileSync(join(ziel, datei), "utf8")).result);
  const kennung = (mutator) => mutants.find(({ mutatorName }) => mutatorName === mutator).id;
  const stellen = Object.fromEntries(mutants.map(({ id, location }) => [id, { datei: join(wurzel, "src/cb.mjs"), offset: offsetAus(quelle, location.start) }]));
  const ausgefuehrt = ausgefuehrteStellen(prozesse, stellen);
  assert.ok(ausgefuehrt.includes(kennung("ArrowFunction")), "der Mutant ArrowFunction an der erzeugten Pfeilfunktion gilt als ausgeführt");
  assert.ok(!ausgefuehrt.includes(kennung("ArithmeticOperator")), "der Mutant ArithmeticOperator an y * 2 im nie gerufenen Rumpf gilt nicht als ausgeführt");
}));

const QUELLE_URL = "file:///quelle.mjs";
const MUTANT_ANFANG = 10;
const BEREICH_ENDE = 30;
const prozess = (url, bereich) => [{ url, functions: [{ ranges: [{ startOffset: 0, endOffset: 99, count: 1 }, bereich] }] }];
const nullBereich = (startOffset, endOffset) => ({ startOffset, endOffset, count: 0 });

const REGELN = [
  ["ein Bereich mit Zählwert 0, der genau am Mutantenanfang beginnt, zählt nicht: ausgeführt", [prozess(QUELLE_URL, nullBereich(MUTANT_ANFANG, BEREICH_ENDE))], MUTANT_ANFANG, true],
  ["der Mutantenanfang echt innerhalb eines Bereichs mit Zählwert 0: nicht ausgeführt", [prozess(QUELLE_URL, nullBereich(MUTANT_ANFANG - 1, BEREICH_ENDE))], MUTANT_ANFANG, false],
  ["der Mutantenanfang genau am Bereichsende: ausgeführt", [prozess(QUELLE_URL, nullBereich(0, MUTANT_ANFANG))], MUTANT_ANFANG, true],
  ["der Mutantenanfang nach dem Bereich mit Zählwert 0: ausgeführt", [prozess(QUELLE_URL, nullBereich(0, MUTANT_ANFANG - 1))], MUTANT_ANFANG, true],
  ["die Testdatei lädt die Quelldatei nicht: nicht ausgeführt", [prozess("file:///andere.mjs", nullBereich(BEREICH_ENDE, BEREICH_ENDE + 1))], MUTANT_ANFANG, false],
  ["ein Prozess der Testdatei führt ihn aus, ein anderer nicht: ausgeführt", [prozess(QUELLE_URL, nullBereich(MUTANT_ANFANG - 1, BEREICH_ENDE)), prozess(QUELLE_URL, nullBereich(BEREICH_ENDE, BEREICH_ENDE + 1))], MUTANT_ANFANG, true],
];

test("Regel der Zuordnung: ein Mutant fehlt nur, wenn sein Anfang echt innerhalb eines Bereichs mit Zählwert 0 liegt, oder die Datei nicht geladen ist", async () => {
  const ausgefuehrteStellen = await neueZuordnung();
  for (const [fall, prozesse, offset, erwartet] of REGELN) {
    assert.deepEqual(ausgefuehrteStellen(prozesse, { 7: { datei: "/quelle.mjs", offset } }), erwartet ? ["7"] : [], fall);
  }
});
