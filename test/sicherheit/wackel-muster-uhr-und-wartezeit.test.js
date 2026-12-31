import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/kein-wackel-muster";
const NEUE_DATEI = "test/anrufe/neu-ohne-liste.test.js";

async function wackel(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

const WARTEZEITEN = [
  ["sleep mit Zahl", 2, "import { sleep } from './hilfe.js';\nawait sleep(100);\n"],
  ["delay mit Zahl", 2, "import { delay } from './hilfe.js';\nawait delay(5);\n"],
  ["sleep mit benannter Zahl", 3, "import { sleep } from './hilfe.js';\nconst FRIST = 100;\nawait sleep(FRIST);\n"],
  ["Methode sleep mit Zahl", 2, "const h = {};\nawait h.sleep(100);\n"],
  ["setTimeout über ein Objekt mit Zahl", 2, "const zeit = {};\nzeit.setTimeout(() => {}, 100);\n"],
  ["setInterval über ein Objekt mit Zahl", 2, "const zeit = {};\nzeit.setInterval(() => {}, 100);\n"],
];

for (const [name, zeile, quelltext] of WARTEZEITEN) {
  test(`feste Wartezeit in neuer Testdatei: ${name} meldet Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(NEUE_DATEI, quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, zeile);
    assert.match(gefunden[0].message, /feste Wartezeit/);
    assert.match(gefunden[0].message, /auf Ereignis warten/);
  });
}

const EREIGNISSE = [
  ["sleep mit Variable", "import { sleep } from './hilfe.js';\nexport const a = (ms) => sleep(ms);\n"],
  ["sleep mit 0", "import { sleep } from './hilfe.js';\nawait sleep(0);\n"],
  ["sleep ohne Argument", "import { sleep } from './hilfe.js';\nawait sleep();\n"],
  ["setTimeout mit Variable als Frist", "const zeit = {};\nzeit.setTimeout(() => {}, Number(process.env.X));\n"],
  ["setTimeout nur mit Rückruf", "const zeit = {};\nzeit.setTimeout(() => {});\n"],
  ["anderer Aufruf mit Zahl", "const h = {};\nh.warteAuf(100);\n"],
  ["Zahl nur als zweites Argument von sleep", "import { sleep } from './hilfe.js';\nawait sleep(undefined, 100);\n"],
  ["globales setTimeout bleibt bei der Sperre der Globalen", "setTimeout(() => {}, 100);\n"],
  ["Warten auf ein Ereignis", "import { once } from 'node:events';\nexport const a = (quelle) => once(quelle, 'fertig');\n"],
];

for (const [name, quelltext] of EREIGNISSE) {
  test(`kein feste Wartezeit in neuer Testdatei: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(NEUE_DATEI, quelltext), []);
  });
}

const UHREN = [
  ["globalThis.Date.now()", "export const jetzt = globalThis.Date.now();\n"],
  ["new globalThis.Date() ohne Argument", "export const jetzt = new globalThis.Date();\n"],
  ["globalThis['Date'].now()", "export const jetzt = globalThis['Date'].now();\n"],
];

for (const [name, quelltext] of UHREN) {
  test(`echte Uhr in neuer Testdatei: ${name} meldet Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(NEUE_DATEI, quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, 1);
    assert.match(gefunden[0].message, /echte Uhr/);
    assert.match(gefunden[0].message, /Uhr einspeisen \(jumpClock aus test\/fake-clock\.js\)/);
  });
}

const GUTE_UHREN = [
  ["new globalThis.Date(Wert)", "export const a = (wert) => new globalThis.Date(wert);\n"],
  ["globalThis.Date.parse", "export const a = (wert) => globalThis.Date.parse(wert);\n"],
  ["globalThis.Date.UTC", "export const a = () => globalThis.Date.UTC(2026, 0, 1);\n"],
  ["eingespeiste Uhr", "export const a = (uhr) => uhr.now();\n"],
  ["globalThis.JSON.now", "export const a = () => globalThis.JSON.now();\n"],
  ["now ohne Objekt", "const now = () => 1;\nexport const a = now();\n"],
];

for (const [name, quelltext] of GUTE_UHREN) {
  test(`echte Uhr in neuer Testdatei: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(NEUE_DATEI, quelltext), []);
  });
}
