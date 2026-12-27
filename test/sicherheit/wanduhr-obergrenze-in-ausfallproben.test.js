import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { ESLint } from "eslint";

const WURZEL = resolve(import.meta.dirname, "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/keine-wanduhr-obergrenze";
const NEUE_DATEI = "test/ausfallproben/neu-ohne-liste.test.js";
const AUSNAHME = "test/ausfallproben/erfunden-mit-zwei-grenzen.test.js";
const GEFUEHRT = 2;
const mitAusnahme = new ESLint({
  cwd: WURZEL,
  overrideConfig: { files: [AUSNAHME], rules: { [REGEL]: ["error", { ausnahmen: { [AUSNAHME]: GEFUEHRT } }] } },
});
const GRENZE = "const lauf = {};\nexport const a = lauf.gemessen <= 2000;\n";

async function wanduhr(datei, quelltext, pruefer = eslint) {
  const [ergebnis] = await pruefer.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

function mitGrenzen(anzahl) {
  const grenzen = Array.from({ length: anzahl }, (_, nummer) => `export const a${nummer} = lauf.gemessen <= 2000;\n`);
  return `const lauf = {};\n${grenzen.join("")}`;
}

const FESTE_GRENZEN = [
  ["gemessen gegen eine Zahl", GRENZE],
  ["Ms-Name gegen eine Zahl mit <", "const beleg = {};\nexport const a = beleg.langsamsteAntwortMs < 1900;\n"],
  ["dauerMs gegen eine const-Zahl", "const SCHWELLE_MS = 2000;\nconst lauf = {};\nexport const a = lauf.dauerMs <= SCHWELLE_MS;\n"],
  ["Grenze links mit >=", "const lauf = {};\nexport const a = 2000 >= lauf.gemessen;\n"],
  ["Grenze links mit >", "const lauf = {};\nexport const a = 2000 > lauf.gemessen;\n"],
  ["einfacher Name gemessen", "const gemessen = 1;\nexport const a = gemessen <= 2000;\n"],
  ["Name mit Ms am Ende", "const antwortMs = 1;\nexport const a = antwortMs <= 2000;\n"],
];

for (const [name, quelltext] of FESTE_GRENZEN) {
  test(`feste Wanduhr-Obergrenze in neuer Ausfallproben-Testdatei: ${name} meldet Zeile und Weg`, async () => {
    const gefunden = await wanduhr(NEUE_DATEI, quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, quelltext.split("\n").findIndex((zeile) => zeile.startsWith("export const a")) + 1);
    assert.equal(
      gefunden[0].message,
      "Feste Wanduhr-Obergrenze: Die Messung schwankt unter Runner-Last und macht den Test zufällig rot. Richtig: die Uhr einspeisen (Vorbild test/ausfallproben/ausfallprobe-instanz-tod-laststabil.test.js) und den genauen Wert prüfen, oder den Abstand zur Last messen statt einer festen Obergrenze.",
    );
  });
}

const ERLAUBT = [
  ["Untergrenze mit >=", "const lauf = {};\nexport const a = lauf.gemessen >= 900;\n"],
  ["Untergrenze mit >", "const lauf = {};\nexport const a = lauf.gemessen > 2000;\n"],
  ["Untergrenze mit Zahl links und <=", "const lauf = {};\nexport const a = 900 <= lauf.gemessen;\n"],
  ["Untergrenze mit Zahl links und <", "const lauf = {};\nexport const a = 900 < lauf.gemessen;\n"],
  ["Grenze aus der Ausgabe", "const lauf = {};\nexport const a = lauf.gemessen <= lauf.schwelle;\n"],
  ["Grenze aus einer veränderlichen Variable", "let grenze = 2000;\nconst lauf = {};\nexport const a = lauf.gemessen <= grenze;\n"],
  ["Name ohne Zeitbezug", "const lauf = {};\nexport const a = lauf.anzahl <= 5;\n"],
  ["Gleichheit", "const lauf = {};\nexport const a = lauf.gemessen === 100;\n"],
  ["Name mit Ms mitten im Wort", "const gemessenMsAlt = 1;\nexport const a = gemessenMsAlt <= 2000;\n"],
  ["Grenze als Text", 'const lauf = {};\nexport const a = lauf.gemessen <= "2000";\n'],
];

for (const [name, quelltext] of ERLAUBT) {
  test(`Ausfallproben-Testdatei: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wanduhr(NEUE_DATEI, quelltext), []);
  });
}

test("Testdatei außerhalb von test/ausfallproben wird nicht geprüft", async () => {
  assert.deepEqual(await wanduhr("test/anrufe/neu-ohne-liste.test.js", GRENZE), []);
});

test("jede feste Grenze einer neuen Datei wird einzeln gemeldet", async () => {
  const gefunden = await wanduhr(NEUE_DATEI, mitGrenzen(2));
  assert.deepEqual(gefunden.map(({ line }) => line), [2, 3]);
});

test("eine ausgenommene Datei mit genau so vielen festen Grenzen wie geführt bleibt grün", async () => {
  assert.deepEqual(await wanduhr(AUSNAHME, mitGrenzen(GEFUEHRT), mitAusnahme), []);
});

test("eine ausgenommene Datei mit einer Grenze mehr als geführt meldet nur die überzählige", async () => {
  const gefunden = await wanduhr(AUSNAHME, mitGrenzen(GEFUEHRT + 1), mitAusnahme);
  assert.equal(gefunden.length, 1);
  assert.equal(gefunden[0].line, GEFUEHRT + 2);
  assert.match(gefunden[0].message, /^Feste Wanduhr-Obergrenze/);
});

test("eine ausgenommene Datei mit weniger Grenzen als geführt meldet: Zahl senken", async () => {
  const gefunden = await wanduhr(AUSNAHME, mitGrenzen(GEFUEHRT - 1), mitAusnahme);
  assert.equal(gefunden.length, 1);
  assert.match(gefunden[0].message, new RegExp(`^Zahl senken: ${AUSNAHME} hat nur noch 1 .* geführt sind ${GEFUEHRT} `));
});

test("eine ausgenommene Datei ohne feste Grenze meldet: Datei aus Liste streichen", async () => {
  const gefunden = await wanduhr(AUSNAHME, "export const a = 1;\n", mitAusnahme);
  assert.equal(gefunden.length, 1);
  assert.equal(gefunden[0].message, `Datei aus Liste streichen: ${AUSNAHME} hat keine feste Wanduhr-Obergrenze mehr.`);
});

test("alle Testdateien unter test/ausfallproben lintet ohne Fund dieser Regel", async () => {
  const ergebnisse = await eslint.lintFiles(["test/ausfallproben/**/*.js"]);
  const funde = ergebnisse.flatMap((ergebnis) => ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL));
  assert.deepEqual(funde, []);
});
