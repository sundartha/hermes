import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

import konfiguration from "../../eslint.config.js";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/kein-wackel-muster";
const NEUE_DATEI = "test/anrufe/neu-ohne-liste.test.js";
const TESTREGELN = konfiguration.find((eintrag) => eintrag.name === "hermes-testregeln");
const [, OPTIONEN] = TESTREGELN.rules[REGEL];
const { zusatz: ZUSATZ } = OPTIONEN;
const [GELISTET, STELLEN] = Object.entries(ZUSATZ).find(([, muster]) => Object.keys(muster).join() === "feste-wartezeit");

async function wackel(datei, quelltext, pruefer = eslint) {
  const [ergebnis] = await pruefer.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

const WARTEZEITEN = [
  ["sleep mit Zahl", "import { sleep } from './hilfe.js';\nawait sleep(100);\n"],
  ["delay mit Zahl", "import { delay } from './hilfe.js';\nawait delay(5);\n"],
  ["sleep mit benannter Zahl", "import { sleep } from './hilfe.js';\nconst FRIST = 100;\nawait sleep(FRIST);\n"],
  ["Methode sleep mit Zahl", "const h = {};\nawait h.sleep(100);\n"],
  ["setTimeout über ein Objekt mit Zahl", "const zeit = {};\nzeit.setTimeout(() => {}, 100);\n"],
  ["setInterval über ein Objekt mit Zahl", "const zeit = {};\nzeit.setInterval(() => {}, 100);\n"],
];

for (const [name, quelltext] of WARTEZEITEN) {
  test(`feste Wartezeit in neuer Testdatei: ${name} meldet Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(NEUE_DATEI, quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, quelltext.split("\n").findIndex((zeile) => /sleep\(|delay\(|\.set(Timeout|Interval)\(/.test(zeile) && !zeile.startsWith("import")) + 1);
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

test("der Bestand der festen Wartezeiten bleibt grün und steht nur mit bekannten Mustern in der Config", async () => {
  assert.ok(Object.keys(ZUSATZ).length > 0);
  for (const muster of Object.values(ZUSATZ)) for (const name of Object.keys(muster)) assert.ok(["feste-wartezeit", "echte-uhr"].includes(name));
  const ergebnisse = await eslint.lintFiles(Object.keys(ZUSATZ));
  const funde = ergebnisse.flatMap((ergebnis) => ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL));
  assert.deepEqual(funde, []);
});

test("gelistete Datei: die gelisteten Stellen bleiben grün, eine weitere wird gemeldet", async () => {
  const zahl = STELLEN["feste-wartezeit"];
  const zeile = "await sleep(100);\n";
  assert.deepEqual(await wackel(GELISTET, zeile.repeat(zahl)), []);
  const gefunden = await wackel(GELISTET, zeile.repeat(zahl + 1));
  assert.equal(gefunden.length, zahl + 1);
  assert.match(gefunden[0].message, /feste Wartezeit/);
});

test("gelistete Datei ohne feste Wartezeit meldet: Datei aus Liste streichen", async () => {
  const gefunden = await wackel(GELISTET, "export const a = 1;\n");
  assert.equal(gefunden.length, 1);
  assert.equal(gefunden[0].message, `Datei aus Liste streichen: ${GELISTET} hat das Muster feste-wartezeit nicht mehr.`);
});

test("gelistete Datei mit weniger Stellen meldet: Zahl in der Liste senken", async () => {
  const datei = "test/anrufe/erfunden-mit-zwei-wartezeiten.test.js";
  const mitZweiGelisteten = new ESLint({
    cwd: WURZEL,
    overrideConfig: { files: [datei], rules: { [REGEL]: ["error", { ...OPTIONEN, zusatz: { [datei]: { "feste-wartezeit": 2 } } }] } },
  });
  const gefunden = await wackel(datei, "await sleep(100);\n", mitZweiGelisteten);
  assert.equal(gefunden.length, 1);
  assert.equal(gefunden[0].message, `Zahl in der Liste senken: ${datei} hat das Muster feste-wartezeit nur noch 1-mal, gelistet sind 2.`);
});

test("die Uhr in einer gelisteten Datei wird weiter gemeldet, wenn nur Wartezeiten gelistet sind", async () => {
  const gefunden = await wackel(GELISTET, `${"await sleep(100);\n".repeat(STELLEN["feste-wartezeit"])}export const a = globalThis.Date.now();\n`);
  assert.equal(gefunden.length, 1);
  assert.match(gefunden[0].message, /echte Uhr/);
});

const EINGEFROREN = {
  "test/anrufe/el-lookup-webhook.test.js": 1,
  "test/rueckfrage/el-consult-neustart.test.js": 5,
  "test/sicherheit/fehler-log.test.js": 1,
};

test("der Bestand der festen Wartezeiten in der Config wächst nicht über den eingefrorenen Stand", () => {
  for (const [datei, muster] of Object.entries(ZUSATZ)) {
    assert.deepEqual(Object.keys(muster), ["feste-wartezeit"], datei);
    assert.ok(datei in EINGEFROREN, `${datei} ist neu in der Liste`);
    assert.ok(muster["feste-wartezeit"] <= EINGEFROREN[datei], `${datei} ist gewachsen`);
  }
});
