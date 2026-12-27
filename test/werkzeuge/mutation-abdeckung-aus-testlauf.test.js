import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { eintrag } from "../helpers/abdeckung-im-plan.mjs";
import { gelaufen, imRepo, legeAn, messen, mitProbe, mutation, mutationNachMessung, testsJeFehler, zaehlen, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const quelle = (eins, zwei) => ["export function eins(wert) {", `  return ${eins};`, "}", "export function zwei(wert) {", `  return ${zwei};`, "}", ""].join("\n");
const andere = (drei) => ["export function drei(wert) {", `  return ${drei};`, "}", ""].join("\n");
const QUELLE = quelle("wert + 1", "wert / 2");
const ANDERE = andere("wert * 3");
const [FEHLER_IN_EINS, FEHLER_IN_ZWEI, FEHLER_IN_DREI] = ["return wert - 1;", "return wert * 2;", "return wert / 3;"];

const TESTDATEIEN = {
  "test/eins.test.js": ['import { test } from "node:test";', 'import { eins } from "../src/quelle.mjs";', 'test("eins", () => {', "  eins(1);", "});"],
  "test/zwei-im-kind.test.js": [
    'import assert from "node:assert/strict";',
    'import { spawnSync } from "node:child_process";',
    'import { resolve } from "node:path";',
    'import { test } from "node:test";',
    'import { pathToFileURL } from "node:url";',
    'test("zwei im Kindprozess", () => {',
    '  const adresse = pathToFileURL(resolve("src/quelle.mjs")).href;',
    '  const kind = spawnSync(process.execPath, ["--input-type=module", "-e", `const { zwei } = await import(${JSON.stringify(adresse)}); zwei(1);`], { encoding: "utf8" });',
    "  assert.equal(kind.status, 0, kind.stderr);",
    "});",
  ],
  "test/keins.test.js": ['import { test } from "node:test";', 'test("keins", () => {});'],
  "test/rot.test.js": ['import assert from "node:assert/strict";', 'import { test } from "node:test";', 'import { eins } from "../src/quelle.mjs";', 'test("rot", () => {', "  assert.equal(eins(1), 3);", "});"],
  "test/unlesbar.test.js": [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'import { test } from "node:test";',
    'import { zwei } from "../src/quelle.mjs";',
    'test("unlesbar", () => {',
    "  zwei(1);",
    "  const ziel = process.env.NODE_V8_COVERAGE;",
    "  if (!ziel) return;",
    "  mkdirSync(ziel, { recursive: true });",
    '  writeFileSync(join(ziel, "coverage-1-0-0.json"), \'{"result":[{"scriptId":"7"\');',
    "});",
  ],
  "test/andere.test.js": ['import { test } from "node:test";', 'import { drei } from "../src/andere.mjs";', 'test("drei", () => {', "  drei(1);", "});"],
  "test/neu.test.js": ['import { test } from "node:test";', 'test("neu", () => {});'],
};
const GEMESSEN = Object.keys(TESTDATEIEN).filter((datei) => datei !== "test/neu.test.js");
const ALLE = Object.keys(TESTDATEIEN).sort();
const UNGEFILTERT = ["test/neu.test.js", "test/rot.test.js", "test/unlesbar.test.js"];

function mitQuellen(ablauf) {
  const vorher = { "src/quelle.mjs": quelle("wert", "wert"), "src/andere.mjs": andere("wert"), ...Object.fromEntries(Object.entries(TESTDATEIEN).map(([pfad, zeilen]) => [pfad, [...zeilen, ""].join("\n")])) };
  return mitProbe({ vorher, nachher: { "src/quelle.mjs": QUELLE, "src/andere.mjs": ANDERE } }, ablauf);
}

async function messenMitRotem(probe) {
  const { status, ausgabe, abdeckung } = await messen(probe, GEMESSEN);
  assert.notEqual(status, 0, `Der Testlauf mit der roten Testdatei ist rot: ${ausgabe.slice(-2000)}`);
  assert.ok(abdeckung !== undefined, "Mit TESTABDECKUNG_DATEI schreibt der Testlauf die Abdeckung je Testdatei nach abdeckung-<teil>.json");
  return { ausgabe, abdeckung };
}

const sortiert = (liste) => [...liste].sort();

test("Der Testlauf misst je Testdatei die Abdeckung mit Kindprozessen, trägt den Blob-Hash je Quelldatei und setzt rote und unlesbare Testdateien auf null", ZEITGRENZE, async () => mitQuellen(async (probe) => {
  const { abdeckung, ausgabe } = await messenMitRotem(probe);
  const text = JSON.stringify(abdeckung);
  assert.equal(eintrag(abdeckung, "test/rot.test.js"), null, "Eine rote Testdatei steht in abdeckung-<teil>.json mit null");
  assert.equal(eintrag(abdeckung, "test/unlesbar.test.js"), null, "Eine Testdatei mit unlesbarer Abdeckung steht in abdeckung-<teil>.json mit null");
  for (const datei of ["test/eins.test.js", "test/zwei-im-kind.test.js", "test/keins.test.js", "test/andere.test.js"]) {
    const gemessen = eintrag(abdeckung, datei);
    assert.ok(gemessen !== undefined && gemessen !== null, `${datei} ist grün und hat in abdeckung-<teil>.json eine Messung`);
  }
  assert.equal(eintrag(abdeckung, "test/neu.test.js"), undefined, "Eine Testdatei, die nicht lief, hat keinen Eintrag");
  for (const quelle of ["src/quelle.mjs", "src/andere.mjs"]) {
    const blob = imRepo(probe.repo, "hash-object", quelle);
    assert.ok(text.includes(blob), `abdeckung-<teil>.json trägt für ${quelle} den Git-Blob-Hash ${blob} ihres Inhalts zur Zeit der Messung`);
  }
  const unlesbar = ausgabe.split("\n").filter((zeile) => /test\/unlesbar\.test\.js: Abdeckung unlesbar \(.+\), ungefiltert/.test(zeile));
  assert.ok(unlesbar.length > 0, "Im Protokoll steht die Zeile test/unlesbar.test.js: Abdeckung unlesbar (<Meldung>), ungefiltert");
}));

test("mutation --zaehlen startet keine Testdatei, gibt die Teile aus und schreibt die Stellen der Mutanten", ZEITGRENZE, () => mitQuellen(async (probe) => {
  const { stellen, githubOutput } = await zaehlen(probe);
  assert.deepEqual(gelaufen(probe), [], "Das Zählen startet keine Testdatei");
  assert.equal(githubOutput, "teile=[1,2]\n", "3 Mutanten ergeben 2 Teile zu höchstens 2 Mutanten");
  const nachOrt = Object.values(stellen).sort((links, rechts) => links.datei.localeCompare(rechts.datei) || links.offset - rechts.offset);
  assert.deepEqual(nachOrt, [
    { datei: "src/andere.mjs", offset: ANDERE.indexOf("wert * 3") },
    { datei: "src/quelle.mjs", offset: QUELLE.indexOf("wert + 1") },
    { datei: "src/quelle.mjs", offset: QUELLE.indexOf("wert / 2") },
  ]);
}));

test("Unter einem Mutanten laufen genau die Testdateien, die ihn laut Messung ausführen, dazu jede ohne Eintrag oder mit null", ZEITGRENZE, () => mitQuellen(async (probe) => {
  await messenMitRotem(probe);
  const { stdout } = await mutationNachMessung(probe);
  assert.deepEqual(testsJeFehler(probe), {
    [FEHLER_IN_EINS]: sortiert(["test/eins.test.js", ...UNGEFILTERT]),
    [FEHLER_IN_ZWEI]: sortiert(["test/zwei-im-kind.test.js", ...UNGEFILTERT]),
    [FEHLER_IN_DREI]: sortiert(["test/andere.test.js", ...UNGEFILTERT]),
  });
  assert.doesNotMatch(stdout, /Abdeckung zu anderem Stand gemessen/, "Ohne Änderung seit der Messung bleibt jede Quelldatei gefiltert");
}));

test("Hat eine Quelldatei seit der Messung einen anderen Blob-Hash, laufen ihre Mutanten ungefiltert und das Protokoll nennt sie; gleiche Dateien bleiben gefiltert", ZEITGRENZE, () => mitQuellen(async (probe) => {
  await messenMitRotem(probe);
  legeAn(probe.repo, { "src/quelle.mjs": `export const vorne = 0;\n${QUELLE}` });
  const { stdout } = await mutationNachMessung(probe);
  assert.deepEqual(testsJeFehler(probe), { [FEHLER_IN_EINS]: ALLE, [FEHLER_IN_ZWEI]: ALLE, [FEHLER_IN_DREI]: sortiert(["test/andere.test.js", ...UNGEFILTERT]) });
  assert.match(stdout, /^src\/quelle\.mjs: Abdeckung zu anderem Stand gemessen, ungefiltert$/m);
  assert.doesNotMatch(stdout, /src\/andere\.mjs: Abdeckung zu anderem Stand gemessen/, "Die unveränderte Datei steht nicht im Protokoll");
}));

test("Fehlen die Artefakte der Messung, läuft jeder Mutant gegen jede Testdatei", ZEITGRENZE, () => mitQuellen(async (probe) => {
  await zaehlen(probe);
  await mutation(probe, { umgebung: { MUTANTEN_STELLEN: probe.stellen, MUTATION_ABDECKUNG: join(probe.arbeit, "fehlt") } });
  assert.deepEqual(testsJeFehler(probe), { [FEHLER_IN_EINS]: ALLE, [FEHLER_IN_ZWEI]: ALLE, [FEHLER_IN_DREI]: ALLE });
}));
