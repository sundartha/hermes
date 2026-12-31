import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Instrumenter } from "@stryker-mutator/instrumenter";

import { ausgefuehrteStellen } from "../../tools/pruefen.mjs";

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

const STELLEN = {
  "src/quelle.mjs": ["wert + 1", "wert - 1", "wert * 2", "wert * 3", "wert / 2", "wert % 2", "wert > 0) {", '"positiv"', '"nicht positiv"', '"ja"', '"nein"', "rechts > 1", "rechts < 1", "rechts + 1", '"früh"', '"spät"', "JSON.parse(text)", '"kaputt"', "1 + 1", "2 - 1", "liste.map", "eintrag + 1", "eintrag > 2"],
  "src/getypt.ts": ["wert > 0", '"groß"', '"klein"', "wert * 4"],
  "src/nie-geladen.mjs": ["wert === 1", "2 : 3"],
};

const TESTDATEIEN = [
  ["die die Quelle nur lädt", ['import "../src/quelle.mjs";'], []],
  ["die keine Quelle lädt", ["process.exitCode = 0;"], []],
  ["die getypten Code ruft", ['import { getypt } from "../src/getypt.ts";', "getypt(1);"], ["wert > 0", '"groß"']],
  ["die nur einzelne Zweige nimmt", [
    'import * as quelle from "../src/quelle.mjs";',
    "quelle.gerufen(1);",
    "quelle.verzweigung(1);",
    "quelle.bedingung(1);",
    "quelle.logik(false, 2);",
    "quelle.frueh(true);",
    'quelle.versuch("1");',
    "new quelle.Zaehler().gerufen();",
    "quelle.rueckruf([]);",
  ], ["wert + 1", "wert > 0) {", '"positiv"', '"ja"', "rechts < 1", '"früh"', "JSON.parse(text)", "1 + 1", "liste.map"]],
  ["die alles ruft und die anderen Zweige nimmt", [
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
  ], ["wert + 1", "wert - 1", "wert * 2", "wert * 3", "wert / 2", "wert % 2", "wert > 0) {", '"nicht positiv"', '"nein"', "rechts > 1", "rechts < 1", "rechts + 1", '"spät"', "JSON.parse(text)", '"kaputt"', "2 - 1", "liste.map", "eintrag + 1", "eintrag > 2"]],
];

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

function standAnlegen(ordner, zeilen) {
  mkdirSync(join(ordner, "src"));
  mkdirSync(join(ordner, "test"));
  writeFileSync(join(ordner, "package.json"), JSON.stringify({ type: "module" }));
  for (const [name, inhalt] of Object.entries(QUELLEN)) writeFileSync(join(ordner, name), inhalt);
  writeFileSync(join(ordner, "test/probe.test.mjs"), [...zeilen, ""].join("\n"));
  return realpathSync(ordner);
}

function abdeckungVon(ordner, datei) {
  const ziel = join(ordner, "abdeckung");
  const lauf = spawnSync(process.execPath, [join(ordner, datei)], { cwd: ordner, env: { PATH: process.env.PATH, NODE_V8_COVERAGE: ziel }, encoding: "utf8" });
  assert.equal(lauf.status, 0, lauf.stderr);
  return readdirSync(ziel).map((name) => JSON.parse(readFileSync(join(ziel, name), "utf8")).result);
}

function stellenIn(ordner) {
  return Object.fromEntries(Object.entries(STELLEN).flatMap(([name, texte]) => texte.map((text) => [text, { datei: join(ordner, name), offset: QUELLEN[name].indexOf(text) }])));
}

function mitOrdner(ablauf) {
  const ordner = mkdtempSync(join(tmpdir(), "abdeckung-ohne-instrumentierung-"));
  return ablauf(ordner).finally(() => rmSync(ordner, { recursive: true, force: true }));
}

for (const [fall, zeilen, ausgefuehrt] of TESTDATEIEN) {
  test(`Einer Testdatei, ${fall}, ordnet die Messung genau die ausgeführten Stellen zu`, () => mitOrdner(async (ordner) => {
    const wurzel = standAnlegen(ordner, zeilen);
    assert.deepEqual(ausgefuehrteStellen(abdeckungVon(wurzel, "test/probe.test.mjs"), stellenIn(wurzel)), ausgefuehrt);
  }));
}

test("Eine nie gerufene Pfeilfunktion auf Modulebene: der Mutant ArrowFunction gilt als ausgeführt, der Mutant ArithmeticOperator in ihrem Rumpf nicht", () => mitOrdner(async (ordner) => {
  const quelle = "export const cb = (y) => y * 2;\n";
  const { mutants } = await instrumentieren({ "src/cb.mjs": quelle });
  const wurzel = realpathSync(ordner);
  writeFileSync(join(wurzel, "package.json"), JSON.stringify({ type: "module" }));
  mkdirSync(join(wurzel, "src"));
  writeFileSync(join(wurzel, "src/cb.mjs"), quelle);
  writeFileSync(join(wurzel, "laedt.mjs"), 'import "./src/cb.mjs";\n');
  const prozesse = abdeckungVon(wurzel, "laedt.mjs");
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

test("Regel der Zuordnung: ein Mutant fehlt nur, wenn sein Anfang echt innerhalb eines Bereichs mit Zählwert 0 liegt, oder die Datei nicht geladen ist", () => {
  for (const [fall, prozesse, offset, erwartet] of REGELN) {
    assert.deepEqual(ausgefuehrteStellen(prozesse, { 7: { datei: "/quelle.mjs", offset } }), erwartet ? ["7"] : [], fall);
  }
});
