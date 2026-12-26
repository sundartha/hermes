import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WERKZEUG = resolve(WURZEL, "tools/testverteilung.mjs");
const TESTLAUF = resolve(WURZEL, "test/testbaenke-run.mjs");
const DAUER_VARIABLE = "TESTDAUER_DATEI";
const HOECHSTENS_TEILE = 40;
const MEHR_DATEIEN_ALS_TEILE = 45;
const WARTEZEIT_DER_LANGSAMEN_DATEI_MS = 300;
const ZEITGRENZE_MS = 120_000;
const TESTDATEI_HEUTE = /^test\/.*\.test\.[cm]?[jt]s$/;
const SZENARIO_ORDNER = "test/anrufe/nachgestellter-anruf/";

const ordner = [];
after(() => {
  for (const pfad of ordner) rmSync(pfad, { recursive: true, force: true });
});

function neuerOrdner(name) {
  const pfad = mkdtempSync(join(tmpdir(), `${name}-`));
  ordner.push(pfad);
  return pfad;
}

async function werkzeug(argumente, { cwd = WURZEL, env = process.env } = {}) {
  const lauf = await skriptLauf(`testverteilung.mjs ${argumente[0]}`, [process.execPath, WERKZEUG, ...argumente], { cwd, env });
  return { status: lauf.status, ausgabe: lauf.stdout, fehler: lauf.stderr };
}

function dauernDatei(dauern) {
  const pfad = join(neuerOrdner("dauern"), "dauer.json");
  writeFileSync(pfad, JSON.stringify(dauern));
  return pfad;
}

async function verteilen(dateien, { dauern, teile, gleichzeitig } = {}) {
  const argumente = ["verteilen"];
  if (teile !== undefined) argumente.push("--teile", String(teile));
  if (gleichzeitig !== undefined) argumente.push("--gleichzeitig", String(gleichzeitig));
  if (dauern !== undefined) argumente.push("--dauern", typeof dauern === "string" ? dauern : dauernDatei(dauern));
  const lauf = await werkzeug([...argumente, ...dateien]);
  assert.equal(lauf.status, 0, `node tools/testverteilung.mjs ${argumente.join(" ")} <dateien> endet mit 0 und gibt die Teile als JSON aus; stderr: ${lauf.fehler}`);
  return { teile: JSON.parse(lauf.ausgabe), fehler: lauf.fehler };
}

function sortiert(teile) {
  return teile.map((teil) => [...teil].sort());
}

function pruefeJedeDateiGenauEinmal(teile, dateien) {
  const gezaehlt = new Map();
  for (const datei of teile.flat()) gezaehlt.set(datei, (gezaehlt.get(datei) ?? 0) + 1);
  for (const datei of dateien) assert.equal(gezaehlt.get(datei), 1, `${datei} steht in genau einem Teil`);
  assert.equal(gezaehlt.size, dateien.length, "Kein Teil enthält eine Datei, die nicht in der Liste steht");
}

function dateienVon(namen) {
  return namen.map((name) => `test/${name}.test.js`);
}

test("Nach Dauer absteigend, jede Datei in den Teil mit der kleinsten Summe: 2 Teile mit a=5, b=4, c=3, d=3 ergeben a+d und b+c", { timeout: ZEITGRENZE_MS }, async () => {
  const [a, b, c, d] = dateienVon(["a", "b", "c", "d"]);
  const { teile } = await verteilen([d, c, b, a], { teile: 2, dauern: { [a]: 5, [b]: 4, [c]: 3, [d]: 3 } });
  assert.deepEqual(sortiert(teile), [[a, d], [b, c]], "Teil 1 = a, d; Teil 2 = b, c");
});

test("Laufen in einem Teil 2 Dateien gleichzeitig, zählt, wann der Teil fertig ist: a=4, b=4, x=6, y=6, z=8 ergeben a+z (fertig nach 8) und b+x+y (fertig nach 10)", { timeout: ZEITGRENZE_MS }, async () => {
  const [a, b, x, y, z] = dateienVon(["a", "b", "x", "y", "z"]);
  const dauern = { [a]: 4, [b]: 4, [x]: 6, [y]: 6, [z]: 8 };
  const { teile } = await verteilen([a, b, x, y, z], { teile: 2, gleichzeitig: 2, dauern });
  assert.deepEqual(sortiert(teile), [[a, z], [b, x, y]], "Nach gleicher Summe wären es a+b+z und x+y: z startete als letzte Datei erst nach 4, und der Teil wäre erst nach 12 fertig");
});

for (const [fall, dauerVon] of [
  ["mit Dauern", (nummer) => nummer + 1],
  ["ohne Dauern", undefined],
]) {
  test(`Laufen in einem Teil 4 Dateien gleichzeitig, ${fall}: Es bleiben 40 Teile, keiner ist leer, jede Datei steht in genau einem`, { timeout: ZEITGRENZE_MS }, async () => {
    const dateien = Array.from({ length: MEHR_DATEIEN_ALS_TEILE }, (_, nummer) => `test/teil/datei-${nummer}.test.js`);
    const dauern = dauerVon && Object.fromEntries(dateien.map((datei, nummer) => [datei, dauerVon(nummer)]));
    const { teile } = await verteilen(dateien, { gleichzeitig: 4, dauern });
    assert.equal(teile.length, HOECHSTENS_TEILE, `${HOECHSTENS_TEILE} Teile`);
    assert.ok(teile.every((teil) => teil.length > 0), "kein Teil ist leer");
    pruefeJedeDateiGenauEinmal(teile, dateien);
  });
}

test("Eine Datei ohne Messwert bekommt den Median der übrigen Messwerte, nicht 0, 1 oder den Mittelwert", { timeout: ZEITGRENZE_MS }, async () => {
  const [a, b, c, ohneMesswert] = dateienVon(["a", "b", "c", "n"]);
  const { teile } = await verteilen([a, b, c, ohneMesswert], { teile: 3, dauern: { [a]: 9, [b]: 1, [c]: 4 } });
  assert.deepEqual(sortiert(teile), [[a], [b, c], [ohneMesswert]], "n zählt mit dem Median 4: Reihenfolge a, c, n, b; b geht bei Gleichstand in den Teil mit der kleineren Nummer");
});

test("Hat keine Datei einen Messwert, warnt das Werkzeug, zählt jede gleich und die Reihenfolge folgt dem Pfad", { timeout: ZEITGRENZE_MS }, async () => {
  const [x, y, z] = dateienVon(["x", "y", "z"]);
  const { teile, fehler } = await verteilen([z, y, x], { teile: 2, dauern: { "test/anders.test.js": 7 } });
  assert.deepEqual(sortiert(teile), [[x, z], [y]], "x in Teil 1, y in Teil 2, z bei Gleichstand in Teil 1");
  assert.match(fehler, /::warning::/, "Dauern, die keine der verteilten Dateien betreffen, helfen so wenig wie gar keine, das steht als Warnung im Protokoll");
});

test("Hat mindestens eine Datei einen Messwert, warnt das Werkzeug nicht, denn neue Dateien ohne Dauer sind normal", { timeout: ZEITGRENZE_MS }, async () => {
  const [gemessen, neu] = dateienVon(["gemessen", "neu"]);
  const { fehler } = await verteilen([gemessen, neu], { teile: 2, dauern: { [gemessen]: 7 } });
  assert.doesNotMatch(fehler, /::warning::/, "Keine Warnung, wenn nur eine neue Datei keine Dauer hat");
});

test("Fehlt die Datei mit den Dauern, warnt das Werkzeug, endet mit 0 und verteilt mit gleichen Gewichten", { timeout: ZEITGRENZE_MS }, async () => {
  const [x, y, z] = dateienVon(["x", "y", "z"]);
  const fehlt = join(neuerOrdner("ohne-dauern"), "gibt-es-nicht.json");
  const { teile, fehler } = await verteilen([x, y, z], { teile: 2, dauern: fehlt });
  assert.match(fehler, /warn/i, "Fehlende Dauern stehen als Warnung im Protokoll");
  assert.deepEqual(sortiert(teile), [[x, z], [y]], "Ohne Dauern zählt jede Datei gleich");
});

test("Bei mehr als 40 Dateien entstehen genau 40 Teile, keiner leer, jede Datei in genau einem Teil", { timeout: ZEITGRENZE_MS }, async () => {
  const dateien = Array.from({ length: MEHR_DATEIEN_ALS_TEILE }, (_, nummer) => `test/teil/datei-${nummer}.test.js`);
  const dauern = Object.fromEntries(dateien.map((datei, nummer) => [datei, nummer + 1]));
  const { teile } = await verteilen(dateien, { dauern });
  assert.equal(teile.length, HOECHSTENS_TEILE, `höchstens ${HOECHSTENS_TEILE} Teile`);
  assert.ok(teile.every((teil) => teil.length > 0), "kein Teil ist leer");
  pruefeJedeDateiGenauEinmal(teile, dateien);
});

test("Bei weniger als 40 Dateien entstehen genau so viele Teile wie Dateien", { timeout: ZEITGRENZE_MS }, async () => {
  const dateien = dateienVon(["eins", "zwei", "drei"]);
  const { teile } = await verteilen(dateien);
  assert.equal(teile.length, dateien.length, "3 Dateien ergeben 3 Teile");
  assert.ok(teile.every((teil) => teil.length === 1), "jeder Teil hat genau eine Datei");
  pruefeJedeDateiGenauEinmal(teile, dateien);
});

function indexMitNeuenDateien(pfade) {
  const index = join(neuerOrdner("index"), "index");
  const gitOrdner = execFileSync("git", ["rev-parse", "--git-dir"], { cwd: WURZEL, encoding: "utf8" }).trim();
  copyFileSync(resolve(WURZEL, gitOrdner, "index"), index);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  const leer = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: WURZEL, input: "", encoding: "utf8" }).trim();
  for (const pfad of pfade) execFileSync("git", ["update-index", "--add", "--cacheinfo", `100644,${leer},${pfad}`], { cwd: WURZEL, env });
  return env;
}

function zeilen(text) {
  return text.split("\n").filter(Boolean);
}

test("Die Liste für die CI ist jede Testdatei aus git ls-files test ohne die Widget-Browserdateien und ohne die Szenario-Dateien des nachgestellten Anrufs, auch .test.mts und .test.cts", { timeout: ZEITGRENZE_MS }, async () => {
  const neu = ["test/verteilung-probe/neu.test.mts", "test/verteilung-probe/neu.test.cts"];
  const keinTest = "test/verteilung-probe/hilfe.mjs";
  const szenarioProbe = `${SZENARIO_ORDNER}verteilung-probe.test.js`;
  const env = indexMitNeuenDateien([...neu, keinTest, szenarioProbe]);
  const browser = JSON.parse(execFileSync(process.execPath, ["tools/pruefen.mjs", "widget-browser", "--alle"], { cwd: WURZEL, env, encoding: "utf8" })).dateien;
  assert.ok(browser.length > 0, "Es gibt Widget-Browserdateien");
  const erwartet = zeilen(execFileSync("git", ["ls-files", "test"], { cwd: WURZEL, env, encoding: "utf8" })).filter((pfad) => TESTDATEI_HEUTE.test(pfad) && !browser.includes(pfad) && !pfad.startsWith(SZENARIO_ORDNER)).sort();
  const szenario = zeilen(execFileSync("git", ["ls-files", SZENARIO_ORDNER], { cwd: WURZEL, env, encoding: "utf8" })).filter((pfad) => TESTDATEI_HEUTE.test(pfad));
  assert.ok(szenario.length > 0, `Es gibt Szenario-Dateien unter ${SZENARIO_ORDNER}`);
  const lauf = await werkzeug(["liste"], { env });
  assert.equal(lauf.status, 0, `node tools/testverteilung.mjs liste endet mit 0; stderr: ${lauf.fehler}`);
  const liste = zeilen(lauf.ausgabe);
  assert.deepEqual([...liste].sort(), erwartet, "Die Liste ist genau die Menge, die heute über alle 12 Teile läuft");
  for (const pfad of neu) assert.ok(liste.includes(pfad), `${pfad} steht in der Liste`);
  assert.ok(!liste.includes(keinTest), `${keinTest} ist keine Testdatei`);
  assert.ok(!browser.some((pfad) => liste.includes(pfad)), "Keine Widget-Browserdatei steht in der Liste");
  assert.ok(!szenario.some((pfad) => liste.includes(pfad)), "Keine Szenario-Datei des nachgestellten Anrufs steht in der Liste");
  const { teile } = await verteilen(liste);
  assert.equal(teile.length, HOECHSTENS_TEILE, `Der Bestand verteilt sich auf ${HOECHSTENS_TEILE} Teile`);
  pruefeJedeDateiGenauEinmal(teile, liste);
});

const FIXTURES = {
  "test/dauer/gruen.test.js": 'import { test } from "node:test";\ntest("gruen", () => {});\n',
  "test/dauer/langsam.test.js": `import { test } from "node:test";\ntest("langsam", async () => { await new Promise((fertig) => setTimeout(fertig, ${WARTEZEIT_DER_LANGSAMEN_DATEI_MS})); });\n`,
  "test/dauer/rot.test.mjs": 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("rot", () => assert.equal(1, 2));\n',
  "test/dauer/abbruch.test.js": 'throw new Error("bricht beim Laden ab");\n',
};

async function testlauf(env) {
  const projekt = neuerOrdner("testlauf-dauer");
  for (const [pfad, text] of Object.entries(FIXTURES)) {
    mkdirSync(dirname(join(projekt, pfad)), { recursive: true });
    writeFileSync(join(projekt, pfad), text);
  }
  const lauf = await skriptLauf("testbaenke-run.mjs regression", [process.execPath, TESTLAUF, "regression", ...Object.keys(FIXTURES), "--", "--test-concurrency=4"], {
    cwd: projekt,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_ENV: "test", ...env },
  });
  const protokoll = join(projekt, ".pruefung/regression.log");
  return { status: lauf.status, ausgabe: lauf.stdout, protokoll: existsSync(protokoll) ? readFileSync(protokoll, "utf8") : "" };
}

function ohneZeiten(text) {
  return text.replace(/\d+ s,/g, "_ s,").replace(/duration_ms:? [\d.]+/g, "duration_ms _").replace(/\/[^\s:]*testlauf-dauer-[^/\s]+/g, "<projekt>");
}

function subtestZeilen(protokoll) {
  return protokoll.split("\n").filter((zeile) => zeile.trimStart().startsWith("# Subtest:")).sort();
}

test("Ein Testlauf schreibt je gelaufener Testdatei ihre Dauer in Millisekunden, auch für rote Dateien, und die Ausgabe bleibt gleich", { timeout: ZEITGRENZE_MS }, async () => {
  const ziel = join(neuerOrdner("dauer-ziel"), "dauer.json");
  const mit = await testlauf({ [DAUER_VARIABLE]: ziel });
  const ohne = await testlauf({});
  assert.equal(mit.status, ohne.status, "Der Testlauf endet gleich");
  assert.notEqual(mit.status, 0, "Rote Dateien machen den Lauf rot");
  assert.ok(existsSync(ziel), `Mit ${DAUER_VARIABLE} schreibt der Testlauf die Dauern nach ${DAUER_VARIABLE}`);
  const dauern = JSON.parse(readFileSync(ziel, "utf8"));
  assert.deepEqual(Object.keys(dauern).sort(), Object.keys(FIXTURES).sort(), "Jede gelaufene Testdatei steht mit ihrem Pfad relativ zum Repo darin, die roten eingeschlossen");
  for (const [pfad, ms] of Object.entries(dauern)) assert.ok(Number.isFinite(ms) && ms >= 0, `${pfad} hat eine Dauer in Millisekunden, erhalten ${ms}`);
  assert.ok(dauern["test/dauer/langsam.test.js"] >= WARTEZEIT_DER_LANGSAMEN_DATEI_MS, `Die Datei, die ${WARTEZEIT_DER_LANGSAMEN_DATEI_MS} ms wartet, dauert mindestens so viele Millisekunden`);
  assert.equal(ohneZeiten(mit.ausgabe), ohneZeiten(ohne.ausgabe), "Die Ausgabe des Testlaufs bleibt gleich");
  assert.deepEqual(subtestZeilen(mit.protokoll), subtestZeilen(ohne.protokoll), "Die Zeilen # Subtest: im Protokoll bleiben gleich");
});
