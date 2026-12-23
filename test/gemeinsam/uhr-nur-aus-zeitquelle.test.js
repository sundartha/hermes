import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REGEL = "hermes/uhr-nur-aus-zeitquelle";
const ZEITQUELLE = "src/utils/zeitquelle.ts";
const PROBE_JS = "src/probe-uhr.js";
const PROBE_TS = "src/anrufe/call-duration.ts";

const eslint = new ESLint({ cwd: WURZEL });

async function befunde(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

async function erwarteEinenBefund(datei, quelltext) {
  const gefunden = await befunde(datei, quelltext);
  assert.equal(gefunden.length, 1, `Uhr-Regel: ${quelltext} in ${datei} wurde nicht genau einmal gemeldet`);
  assert.match(gefunden[0].message, /src\/utils\/zeitquelle\.ts/);
}

async function erwarteBefund(datei, quelltext) {
  const gefunden = await befunde(datei, quelltext);
  assert.ok(gefunden.length >= 1, `Uhr-Regel: ${quelltext} in ${datei} wurde nicht gemeldet`);
}

async function erwarteKeinen(datei, quelltext) {
  const gefunden = await befunde(datei, quelltext);
  assert.deepEqual(gefunden, [], `Uhr-Regel: ${quelltext} in ${datei} wurde gemeldet`);
}

const VERSTOESSE = [
  ["Date.now()", "export const a = () => Date.now();\n"],
  ["Date.now als Wert", "export const a = Date.now;\n"],
  ["new Date()", "export const a = () => new Date();\n"],
  ["performance.now()", "export const a = () => performance.now();\n"],
  ["process.hrtime", "export const a = () => process.hrtime.bigint();\n"],
  ["setTimeout(…)", "export const a = (rueckruf) => setTimeout(rueckruf, 5);\n"],
  ["setInterval als Wert", "export const a = setInterval;\n"],
  ["clearTimeout(…)", "export const a = (wecker) => clearTimeout(wecker);\n"],
  ["clearInterval(…)", "export const a = (takt) => clearInterval(takt);\n"],
  ["globalThis.setTimeout", "export const a = (rueckruf) => globalThis.setTimeout(rueckruf, 5);\n"],
  ["AbortSignal.timeout(…)", "export const a = () => AbortSignal.timeout(5);\n"],
  [
    "ein Import aus node:timers/promises",
    'import { setTimeout as warte } from "node:timers/promises";\nexport const a = warte;\n',
  ],
  ["ein Import aus node:timers", 'import { setImmediate as gleich } from "node:timers";\nexport const a = gleich;\n'],
  ["globalThis.Date.now()", "export const a = () => globalThis.Date.now();\n"],
  ["globalThis.performance.now()", "export const a = () => globalThis.performance.now();\n"],
  ["now aus Date zerlegt", "const { now } = Date;\nexport const a = () => now();\n"],
  ["hrtime aus node:process", 'import { hrtime } from "node:process";\nexport const a = hrtime;\n'],
  ["performance aus node:perf_hooks", 'import { performance as p } from "node:perf_hooks";\nexport const a = p;\n'],
  ['Date["now"]()', 'export const a = () => Date["now"]();\n'],
  ["Date() ohne new", "export const a = () => Date();\n"],
  [
    "steuereTestUhr weiter exportiert",
    'export { steuereTestUhr } from "./utils/zeitquelle.ts";\n',
  ],
];

for (const [name, quelltext] of VERSTOESSE)
  test(`Uhr-Regel: ${name} in src/ ist ein Fehler, der auf die Zeitquelle verweist`, () =>
    erwarteEinenBefund(PROBE_JS, quelltext));

test("Uhr-Regel: typeof setInterval als Typ in src/ ist ein Fehler, der auf die Zeitquelle verweist", () =>
  erwarteEinenBefund(PROBE_TS, "export type Takt = ReturnType<typeof setInterval>;\n"));

test("Uhr-Regel: eine andere Datei unter src/ui/ ist nicht ausgenommen", () =>
  erwarteEinenBefund("src/ui/anderes.js", "export const a = () => Date.now();\n"));

const TEST_UHR_AUFRUFE = [
  [
    "über einen benannten Import",
    'import { steuereTestUhr } from "./utils/zeitquelle.ts";\nexport const a = () => steuereTestUhr({ art: "anhalten" });\n',
  ],
  [
    "über einen Namensraum-Import",
    'import * as zeit from "./utils/zeitquelle.ts";\nexport const a = () => zeit.steuereTestUhr({ art: "anhalten" });\n',
  ],
  [
    "über einen dynamischen Import",
    'export const a = async () => {\n  const zeit = await import("./utils/zeitquelle.ts");\n  zeit.steuereTestUhr({ art: "anhalten" });\n};\n',
  ],
];

for (const [name, quelltext] of TEST_UHR_AUFRUFE)
  test(`Uhr-Regel: ein Aufruf von steuereTestUhr ${name} in src/ ist ein Fehler`, () =>
    erwarteBefund(PROBE_JS, quelltext));

const ERLAUBT = [
  ["new Date(wert)", "export const a = (wert) => new Date(wert);\n"],
  ["Date.parse(…)", "export const a = (text) => Date.parse(text);\n"],
  ["new Date(5)", "export const a = () => new Date(5);\n"],
  ['Date.parse("a")', 'export const a = () => Date.parse("a");\n'],
  ["eine Zerlegung ohne Uhr", "export const a = (obj) => {\n  const { a } = obj;\n  return a;\n};\n"],
  [
    "eine Funktion der Zeitquelle",
    'import { jetztMs, stelleWecker } from "./utils/zeitquelle.ts";\nexport const a = (f) => stelleWecker(f, jetztMs());\n',
  ],
];

for (const [name, quelltext] of ERLAUBT)
  test(`Uhr-Regel: ${name} in src/ bleibt ohne Meldung`, () => erwarteKeinen(PROBE_JS, quelltext));

const UHR_IN_DER_ZEITQUELLE = [
  "export const a = () => Date.now();",
  "export const b = () => new Date();",
  "export const c = () => performance.now();",
  "export const d = () => process.hrtime.bigint();",
  "export const e = (f: () => void) => setTimeout(f, 5);",
  "export const g = (t: ReturnType<typeof setInterval>) => clearInterval(t);",
  "export const h = () => AbortSignal.timeout(5);",
  'export const i = (wert: string) => new Date(Date.parse(wert));',
  "",
].join("\n");

test("Uhr-Regel: die Zeitquelle selbst ist nicht Teil der Regel", () => erwarteKeinen(ZEITQUELLE, UHR_IN_DER_ZEITQUELLE));

const ROH = "export const a = () => Date.now();\nexport const b = (f) => setTimeout(f, 5);\n";
test("Uhr-Regel: der Pfad des früheren Browser-Skripts wing-canvas-engine.js ist nicht mehr ausgenommen", () =>
  erwarteBefund("src/ui/wing-canvas-engine.js", ROH));
const FLUEGEL_ANIMATION = "src/ui/widgets/gemeinsam/fluegel-animation.ts";
test("Uhr-Regel: das Browser-Modul fluegel-animation.ts ist ausgenommen", async () => {
  const [ergebnis] = await eslint.lintText(ROH, { filePath: resolve(WURZEL, FLUEGEL_ANIMATION) });
  const abbrueche = ergebnis.messages.filter((meldung) => meldung.fatal).map((meldung) => meldung.message);
  assert.deepEqual(abbrueche, [], `${FLUEGEL_ANIMATION} gibt es und ESLint prüft sie mit den Regeln für src/`);
  await erwarteKeinen(FLUEGEL_ANIMATION, ROH);
});
test("Uhr-Regel: eine andere Datei unter src/ui/widgets/gemeinsam/ ist nicht ausgenommen", () =>
  erwarteBefund("src/ui/widgets/gemeinsam/fluegel-netz.ts", ROH));
test("Uhr-Regel: test/ ist nicht Teil der Regel", () => erwarteKeinen("test/probe-uhr.js", ROH));

function gitGrep(...argumente) {
  try {
    return execFileSync("git", ["grep", ...argumente], { cwd: WURZEL, encoding: "utf8" });
  } catch (fehler) {
    assert.equal(fehler.status, 1, "git grep ist fehlgeschlagen");
    return "";
  }
}

test("Uhr-Regel: keine Bestandsliste und keine Unterdrückung für die Regel", () => {
  const unterdrueckt = readFileSync(resolve(WURZEL, "eslint-suppressions.json"), "utf8");
  assert.equal(unterdrueckt.includes(REGEL), false);
  assert.equal(gitGrep("-l", "uhr-nur-aus-zeitquelle", "--", "tools/basis"), "");
});
