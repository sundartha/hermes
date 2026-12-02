import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { ESLint } from "eslint";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const LISTE_PFAD = "tools/basis/wackel-muster.json";
const LISTE = JSON.parse(readFileSync(join(WURZEL, LISTE_PFAD), "utf8"));
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/kein-wackel-muster";
const NEUE_DATEI = "test/anrufe/neu-ohne-liste.test.js";
const MUSTER = "geteilter-zustand";
const KOPF = 'import { test, beforeEach, afterEach } from "node:test";\n';

async function wackel(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

const GETEILT = [
  ["in einem Test beschrieben, im nächsten gelesen", "let zaehler = 0;\ntest('a', () => {\n  zaehler = 5;\n});\ntest('b', () => {\n  console.log(zaehler);\n});\n", 2],
  ["var statt let", "var liste = [];\ntest('a', () => {\n  liste = [1];\n});\ntest('b', () => {\n  console.log(liste);\n});\n", 2],
  ["hochgezählt und im anderen Test gelesen", "let n = 0;\ntest('a', () => {\n  n++;\n});\nit('b', () => {\n  console.log(n);\n});\n", 2],
  ["test.only als zweiter Test", "let n = 0;\ntest('a', async () => {\n  n += 1;\n});\ntest.only('b', function () {\n  console.log(n);\n});\n", 2],
];

for (const [name, quelltext, zeile] of GETEILT) {
  test(`geteilter Zustand in neuer Testdatei: ${name} meldet Datei, Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(NEUE_DATEI, KOPF + quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, zeile);
    assert.match(gefunden[0].message, /geteilter Zustand/);
    assert.match(gefunden[0].message, /je Test eigenen Zustand anlegen oder im afterEach zurücksetzen/);
  });
}

const OHNE_TEILEN = [
  ["nur in einem Test beschrieben und gelesen", "let n = 0;\ntest('a', () => {\n  n = 1;\n  console.log(n);\n});\ntest('b', () => {});\n"],
  ["in beforeEach neu gesetzt", "let n = 0;\nbeforeEach(() => {\n  n = 0;\n});\ntest('a', () => {\n  n = 1;\n});\ntest('b', () => {\n  console.log(n);\n});\n"],
  ["im afterEach zurückgesetzt", "let n = 0;\nafterEach(() => {\n  n = 0;\n});\ntest('a', () => {\n  n = 1;\n});\ntest('b', () => {\n  console.log(n);\n});\n"],
  ["nur außerhalb der Tests gesetzt", "let n = 0;\nn = 2;\ntest('a', () => {\n  console.log(n);\n});\ntest('b', () => {\n  console.log(n);\n});\n"],
  ["const wird nie beschrieben", "const n = [];\ntest('a', () => {\n  n.push(1);\n});\ntest('b', () => {\n  console.log(n);\n});\n"],
  ["Test-eigene let in jedem Test", "test('a', () => {\n  let n = 0;\n  n = 1;\n  console.log(n);\n});\ntest('b', () => {\n  let n = 0;\n  console.log(n);\n});\n"],
  ["in einem Test beschrieben, nur im Hook gelesen", "let n = 0;\nafterEach(() => {\n  console.log(n);\n});\ntest('a', () => {\n  n = 1;\n});\n"],
];

for (const [name, quelltext] of OHNE_TEILEN) {
  test(`kein geteilter Zustand in neuer Testdatei: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(NEUE_DATEI, KOPF + quelltext), []);
  });
}

const GETEILT_QUELLE = KOPF + GETEILT[0][1];
const GELISTET = Object.keys(LISTE).find((datei) => LISTE[datei].includes(MUSTER));

test("gelistete Datei mit geteiltem Zustand bleibt grün", async () => {
  assert.ok(GELISTET);
  assert.deepEqual(await wackel(GELISTET, GETEILT_QUELLE), []);
});

test("gelistete Datei ohne geteilten Zustand meldet: Datei aus Liste streichen", async () => {
  const gefunden = await wackel(GELISTET, "export const a = 1;\n");
  assert.equal(gefunden.length, 1);
  assert.equal(gefunden[0].message, `Datei aus Liste streichen: ${GELISTET} hat das Muster ${MUSTER} nicht mehr.`);
});

test("jede gelistete Datei lintet ohne Fund dieser Regel", async () => {
  const ergebnisse = await eslint.lintFiles(Object.keys(LISTE));
  const funde = ergebnisse.flatMap((ergebnis) => ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL));
  assert.deepEqual(funde, []);
});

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

function bestaende(vorher, nachher) {
  const ordner = mkdtempSync(join(tmpdir(), "wackel-muster-"));
  try {
    git(ordner, "init", "-q");
    schreibe(ordner, ".gitignore", "node_modules\n");
    schreibe(ordner, LISTE_PFAD, `${JSON.stringify(vorher)}\n`);
    symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    schreibe(ordner, LISTE_PFAD, `${JSON.stringify(nachher)}\n`);
    const ergebnis = spawnSync("node", [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
    return { gruen: ergebnis.status === 0, text: ergebnis.stdout };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("wackel-muster-nur-schrumpfend: ein neuer Eintrag in der Liste macht die Bestandsprüfung rot", () => {
  const ergebnis = bestaende({ "test/a.test.js": ["harter-abschuss"] }, { "test/a.test.js": ["harter-abschuss"], "test/b.test.js": [MUSTER] });
  assert.equal(ergebnis.gruen, false);
  assert.match(ergebnis.text, /tools\/basis\/wackel-muster\.json: neu oder öfter eingefroren: .*test\/b\.test\.js/);
});

test("wackel-muster-nur-schrumpfend: ein neues Muster bei einer gelisteten Datei macht die Bestandsprüfung rot", () => {
  const ergebnis = bestaende({ "test/a.test.js": ["harter-abschuss"] }, { "test/a.test.js": ["harter-abschuss", MUSTER] });
  assert.equal(ergebnis.gruen, false);
});

test("wackel-muster-nur-schrumpfend: ein gestrichener Eintrag bleibt grün", () => {
  assert.equal(bestaende({ "test/a.test.js": ["harter-abschuss"], "test/b.test.js": [MUSTER] }, { "test/a.test.js": ["harter-abschuss"] }).gruen, true);
});
