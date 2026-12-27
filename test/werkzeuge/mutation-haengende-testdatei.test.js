import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { mutationUrteil } from "../../tools/pruefen.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const GESTELLTE_UHR = resolve(import.meta.dirname, "gestellte-uhr.mjs");
const ZEITGRENZE_MS = 120_000;
const TESTDATEI_FRIST_MS = 300;
const GESAMTFRIST_MS = 60_000;
const TESTLAUF = [
  'import { writeFileSync } from "node:fs";',
  'import { connect } from "node:net";',
  "const datei = process.argv[3];",
  'if (datei === "test/haengt.test.js" && process.env.__STRYKER_ACTIVE_MUTANT__ === "1") {',
  '  writeFileSync("haengender-prozess.txt", String(process.pid));',
  "  setInterval(() => {}, 1000);",
  `  connect("uhr").on("error", () => {}).write("${TESTDATEI_FRIST_MS}");`,
  "} else {",
  "  process.exitCode = 0;",
  "}",
  "",
].join("\n");

async function mitOrdner(ablauf) {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-haengt-"));
  try {
    return await ablauf(ordner);
  } finally {
    const pid = existsSync(join(ordner, "haengender-prozess.txt")) ? Number(readFileSync(join(ordner, "haengender-prozess.txt"), "utf8")) : 0;
    if (pid > 0 && lebt(pid)) process.kill(pid, "SIGKILL");
    rmSync(ordner, { recursive: true, force: true });
  }
}

function lebt(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (fehler) {
    return fehler.code === "EPERM";
  }
}

async function haengenderLauf(ordner) {
  mkdirSync(join(ordner, "test"));
  writeFileSync(join(ordner, "test/testbaenke-run.mjs"), TESTLAUF);
  const plan = { frist: GESAMTFRIST_MS, testdateiFrist: TESTDATEI_FRIST_MS, tests: ["test/haengt.test.js"], dateien: [], eingebettete: {}, abdeckung: {}, protokoll: join(ordner, "protokoll.jsonl"), basisRot: join(ordner, "basis-rot.json") };
  writeFileSync(join(ordner, "plan.json"), JSON.stringify(plan));
  const { ausgabe } = await skriptLauf("pruefen.mjs mutant", [process.execPath, "--import", GESTELLTE_UHR, PRUEFEN, "mutant"], { cwd: ordner, env: { ...process.env, TEIL: "0", TEILE: "1", __STRYKER_ACTIVE_MUTANT__: "1", MUTATION_PLAN: join(ordner, "plan.json") } });
  const protokoll = join(ordner, "protokoll.jsonl");
  assert.equal(existsSync(protokoll), true, `der Aufruf endet nicht von selbst an der eigenen Testdatei-Frist: ${ausgabe}`);
  return readFileSync(protokoll, "utf8").trim().split("\n").map((zeile) => JSON.parse(zeile));
}

test("Hängt unter dem Mutanten eine Testdatei, aber läuft sie ohne Mutant grün, gilt der Mutant als von genau dieser Datei getötet, nicht als „nicht zu Ende geprüft“", { timeout: ZEITGRENZE_MS }, async () => {
  await mitOrdner(async (ordner) => {
    const zeilen = await haengenderLauf(ordner);
    assert.equal(zeilen.length, 1);
    assert.equal(zeilen[0].id, "1");
    assert.equal(zeilen[0].ergebnis, "getötet");
    assert.equal(zeilen[0].test, "test/haengt.test.js");
    assert.equal(Object.hasOwn(zeilen[0], "liefNoch"), false);
  });
});

test("Nach dem Aufruf läuft der hängende Testlauf nicht mehr", { timeout: ZEITGRENZE_MS }, async () => {
  await mitOrdner(async (ordner) => {
    await haengenderLauf(ordner);
    const pid = Number(readFileSync(join(ordner, "haengender-prozess.txt"), "utf8"));
    assert.equal(lebt(pid), false);
  });
});

const BASIS_HAENGT_TESTLAUF = [
  'import { writeFileSync } from "node:fs";',
  'import { connect } from "node:net";',
  "const datei = process.argv[3];",
  'if (datei === "test/haengt-auch-ohne-mutant.test.js") {',
  '  writeFileSync("haengender-prozess.txt", String(process.pid));',
  "  setInterval(() => {}, 1000);",
  `  const frist = process.env.__STRYKER_ACTIVE_MUTANT__ === "1" ? ${TESTDATEI_FRIST_MS} : ${GESAMTFRIST_MS};`,
  '  connect("uhr").on("error", () => {}).write(String(frist));',
  "} else {",
  "  process.exitCode = 0;",
  "}",
  "",
].join("\n");

async function basisHaengtLauf(ordner) {
  mkdirSync(join(ordner, "test"));
  writeFileSync(join(ordner, "test/testbaenke-run.mjs"), BASIS_HAENGT_TESTLAUF);
  const plan = { frist: GESAMTFRIST_MS, testdateiFrist: TESTDATEI_FRIST_MS, tests: ["test/haengt-auch-ohne-mutant.test.js"], dateien: [], eingebettete: {}, abdeckung: {}, protokoll: join(ordner, "protokoll.jsonl"), basisRot: join(ordner, "basis-rot.json") };
  writeFileSync(join(ordner, "plan.json"), JSON.stringify(plan));
  const { ausgabe } = await skriptLauf("pruefen.mjs mutant", [process.execPath, "--import", GESTELLTE_UHR, PRUEFEN, "mutant"], { cwd: ordner, env: { ...process.env, TEIL: "0", TEILE: "1", __STRYKER_ACTIVE_MUTANT__: "1", MUTATION_PLAN: join(ordner, "plan.json") } });
  const protokoll = join(ordner, "protokoll.jsonl");
  assert.equal(existsSync(protokoll), true, `der Aufruf endet nicht von selbst an der Gesamtfrist: ${ausgabe}`);
  return readFileSync(protokoll, "utf8").trim().split("\n").map((zeile) => JSON.parse(zeile));
}

test("Hängt eine Testdatei auch ohne Mutant (Basis), bleibt das sichtbar „nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen“, nennt die Datei mit ihrer Laufzeit als liefNoch und gilt nicht als getötet", { timeout: ZEITGRENZE_MS }, async () => {
  await mitOrdner(async (ordner) => {
    const zeilen = await basisHaengtLauf(ordner);
    assert.equal(zeilen.length, 1);
    assert.equal(zeilen[0].ergebnis, "nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen");
    assert.equal(Object.hasOwn(zeilen[0], "unbemerkt"), false, "Nach abgelaufener Frist ist offen, ob der Fehler unbemerkt bliebe");
    assert.notEqual(zeilen[0].ergebnis, "getötet");
    assert.equal(Object.hasOwn(zeilen[0], "test"), false);
    const { liefNoch } = zeilen[0];
    assert.equal(liefNoch.length, 1);
    const [{ datei, sekunden }] = liefNoch;
    assert.equal(datei, "test/haengt-auch-ohne-mutant.test.js");
    assert.equal(sekunden, GESAMTFRIST_MS / 1000);
  });
});

const LAST_TIMEOUT_TESTLAUF = [
  'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
  'import { connect } from "node:net";',
  "const datei = process.argv[3];",
  'const zaehlerDatei = "aufrufe.json";',
  'const aufrufe = existsSync(zaehlerDatei) ? JSON.parse(readFileSync(zaehlerDatei, "utf8")) : {};',
  "aufrufe[datei] = (aufrufe[datei] ?? 0) + 1;",
  "writeFileSync(zaehlerDatei, JSON.stringify(aufrufe));",
  'if (datei === "test/haengt.test.js" && process.env.__STRYKER_ACTIVE_MUTANT__ === "1" && aufrufe[datei] === 1) {',
  '  writeFileSync("haengender-prozess.txt", String(process.pid));',
  "  setInterval(() => {}, 1000);",
  `  connect("uhr").on("error", () => {}).write("${TESTDATEI_FRIST_MS}");`,
  "} else {",
  "  process.exitCode = 0;",
  "}",
  "",
].join("\n");

const FRIST_WAEHREND_BESTAETIGUNG_MS = 500;
const FRIST_BEI_BESTAETIGUNG_TESTLAUF = LAST_TIMEOUT_TESTLAUF
  .replace(" && aufrufe[datei] === 1) {", ") {")
  .replace(`.write("${TESTDATEI_FRIST_MS}")`, `.write(aufrufe[datei] === 1 ? "${TESTDATEI_FRIST_MS}" : "${FRIST_WAEHREND_BESTAETIGUNG_MS - TESTDATEI_FRIST_MS}")`);

async function lastTimeoutLauf(ordner, { testlauf = LAST_TIMEOUT_TESTLAUF, frist = GESAMTFRIST_MS } = {}) {
  mkdirSync(join(ordner, "test"));
  writeFileSync(join(ordner, "test/testbaenke-run.mjs"), testlauf);
  const plan = { frist, testdateiFrist: TESTDATEI_FRIST_MS, tests: ["test/haengt.test.js"], dateien: [], eingebettete: {}, abdeckung: {}, protokoll: join(ordner, "protokoll.jsonl"), basisRot: join(ordner, "basis-rot.json") };
  writeFileSync(join(ordner, "plan.json"), JSON.stringify(plan));
  const { ausgabe } = await skriptLauf("pruefen.mjs mutant", [process.execPath, "--import", GESTELLTE_UHR, PRUEFEN, "mutant"], { cwd: ordner, env: { ...process.env, TEIL: "0", TEILE: "1", __STRYKER_ACTIVE_MUTANT__: "1", MUTATION_PLAN: join(ordner, "plan.json") } });
  const protokoll = join(ordner, "protokoll.jsonl");
  assert.equal(existsSync(protokoll), true, `der Aufruf endet nicht von selbst an der Gesamtfrist: ${ausgabe}`);
  return readFileSync(protokoll, "utf8").trim().split("\n").map((zeile) => JSON.parse(zeile));
}

test("Hängt eine Testdatei beim ersten Mutant-Lauf nur wegen Last, läuft derselbe Lauf bei der Bestätigung grün, gilt der Mutant nicht als von dieser Datei getötet, sondern als überlebt", { timeout: ZEITGRENZE_MS }, async () => {
  await mitOrdner(async (ordner) => {
    const zeilen = await lastTimeoutLauf(ordner);
    assert.equal(zeilen.length, 1);
    assert.equal(zeilen[0].ergebnis, "überlebt");
    assert.equal(zeilen[0].unbemerkt, true);
    assert.equal(Object.hasOwn(zeilen[0], "test"), false);
  });
});

test("Läuft die Gesamtfrist bei der Bestätigung mit Mutant ab, zählt der grüne Kontrolllauf ohne Mutant nicht als geprüfter Test", { timeout: ZEITGRENZE_MS }, async () => {
  await mitOrdner(async (ordner) => {
    const zeilen = await lastTimeoutLauf(ordner, { testlauf: FRIST_BEI_BESTAETIGUNG_TESTLAUF, frist: FRIST_WAEHREND_BESTAETIGUNG_MS });
    assert.equal(zeilen.length, 1);
    assert.equal(zeilen[0].ergebnis, "nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen");
  });
});

test("Die Zusammenfassung nennt jede Testdatei aus liefNoch mit Laufzeit in der Zeile des Mutanten, und der Mutant bleibt rot", () => {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-haengt-urteil-"));
  const zusammenfassung = join(ordner, "zusammenfassung.md");
  const vorher = { GITHUB_STEP_SUMMARY: process.env.GITHUB_STEP_SUMMARY };
  process.env.GITHUB_STEP_SUMMARY = zusammenfassung;
  try {
    const mutant = { schluessel: "src/quelle.mjs:3/1", mutation: "StringLiteral: \"\"", ergebnis: "nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen", liefNoch: [{ datei: "test/a.test.js", sekunden: 1234 }, { datei: "test/b.test.js", sekunden: 7 }] };
    assert.equal(mutationUrteil([mutant], 1), false);
    const zeile = readFileSync(zusammenfassung, "utf8").split("\n").find((text) => text.includes("src/quelle.mjs:3/1`"));
    assert.ok(zeile.endsWith("| nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen, lief noch: test/a.test.js 1234 s, test/b.test.js 7 s |"), `Die Zeile endet mit Ergebnis und Laufzeiten, ohne Spalte für eine Begründung: ${zeile}`);
    assert.equal(zeile.includes("hängt"), false);
  } finally {
    for (const [name, wert] of Object.entries(vorher)) {
      if (wert === undefined) delete process.env[name];
      else process.env[name] = wert;
    }
    rmSync(ordner, { recursive: true, force: true });
  }
});

test("Ohne hängende Testdatei bleibt die Zeile der Tabelle ohne Zusatz", () => {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-haengt-urteil-"));
  const zusammenfassung = join(ordner, "zusammenfassung.md");
  const vorher = process.env.GITHUB_STEP_SUMMARY;
  process.env.GITHUB_STEP_SUMMARY = zusammenfassung;
  try {
    mutationUrteil([{ schluessel: "src/quelle.mjs:3/1", mutation: "StringLiteral: \"\"", ergebnis: "nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen" }], 1);
    assert.match(readFileSync(zusammenfassung, "utf8"), /\| nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen \|$/m, "Die Zeile endet mit dem Ergebnis, ohne Spalte für eine Begründung");
  } finally {
    if (vorher === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = vorher;
    rmSync(ordner, { recursive: true, force: true });
  }
});
