import assert from "node:assert/strict";
import { test } from "node:test";

import { messen, mitProbe, mutationNachMessung, testsJeFehler, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const ABGESCHNITTEN = "test/abgeschnitten.test.js";
const MISST = "test/misst.test.js";
const quelle = (eins, zwei) => ["export function eins(wert) {", `  return ${eins};`, "}", "export function zwei(wert) {", `  return ${zwei};`, "}", ""].join("\n");
const [FEHLER_IN_EINS, FEHLER_IN_ZWEI] = ["return wert - 1;", "return wert * 2;"];
const RUFT_EINS = ['import { test } from "node:test";', 'import { eins } from "../src/quelle.mjs";', 'test("ruft eins", () => {', "  eins();", "});", ""].join("\n");
const LAEDT_NUR = ['import { test } from "node:test";', 'import "../src/quelle.mjs";', 'test("lädt nur", () => {});', ""].join("\n");
const ABGESCHNITTEN_INHALT = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'import { test } from "node:test";',
  'import { eins } from "../src/quelle.mjs";',
  'test("schreibt einen Rest in die Abdeckung", () => {',
  "  eins();",
  "  mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });",
  '  const rest = join(process.env.NODE_V8_COVERAGE, "coverage-1-0-0.json");',
  '  if (process.env.REST === "ordner") mkdirSync(rest);',
  "  else writeFileSync(rest, process.env.REST);",
  "});",
  "",
].join("\n");
const TESTDATEIEN = { [ABGESCHNITTEN]: ABGESCHNITTEN_INHALT, "test/keins.test.js": LAEDT_NUR, [MISST]: RUFT_EINS };

async function gemessen(rest, pruefe) {
  const vorher = process.env.REST;
  process.env.REST = rest;
  try {
    await mitProbe({ vorher: { "src/quelle.mjs": quelle("wert", "wert"), ...TESTDATEIEN }, nachher: { "src/quelle.mjs": quelle("wert + 1", "wert / 2") } }, async (probe) => {
      const { status, ausgabe } = await messen(probe, Object.keys(TESTDATEIEN));
      assert.equal(status, 0, ausgabe);
      await mutationNachMessung(probe);
      pruefe({ ausgabe, tests: testsJeFehler(probe) });
    });
  } finally {
    if (vorher === undefined) delete process.env.REST;
    else process.env.REST = vorher;
  }
}

const unlesbarZeilen = (ausgabe, datei) => ausgabe.split("\n").filter((zeile) => zeile.includes(datei) && zeile.includes("Abdeckung unlesbar"));
const ABGESCHNITTENE_LAEUFT_IMMER = { [FEHLER_IN_EINS]: [ABGESCHNITTEN, MISST], [FEHLER_IN_ZWEI]: [ABGESCHNITTEN] };

test("Eine abgeschnittene Abdeckungsdatei lässt die Testdatei ungefiltert und wird genannt; die übrigen werden gemessen", ZEITGRENZE, async () => {
  await gemessen('{"result":[{"scriptId":"7"', ({ ausgabe, tests }) => {
    assert.deepEqual(tests, ABGESCHNITTENE_LAEUFT_IMMER);
    assert.equal(unlesbarZeilen(ausgabe, ABGESCHNITTEN).length, 1, ausgabe);
    assert.match(unlesbarZeilen(ausgabe, ABGESCHNITTEN)[0], new RegExp(`^${ABGESCHNITTEN}: Abdeckung unlesbar \\(.+\\), ungefiltert$`));
    assert.deepEqual(unlesbarZeilen(ausgabe, "test/keins.test.js"), []);
    assert.deepEqual(unlesbarZeilen(ausgabe, MISST), []);
  });
});

test("Eine leere Abdeckungsdatei zählt wie eine abgeschnittene", ZEITGRENZE, async () => {
  await gemessen("", ({ ausgabe, tests }) => {
    assert.deepEqual(tests, ABGESCHNITTENE_LAEUFT_IMMER);
    assert.equal(unlesbarZeilen(ausgabe, ABGESCHNITTEN).length, 1, ausgabe);
  });
});

test("Lesbare Abdeckungsdateien werden gemessen, ohne Meldung", ZEITGRENZE, async () => {
  await gemessen('{"result":[]}', ({ ausgabe, tests }) => {
    assert.deepEqual(tests, { [FEHLER_IN_EINS]: [ABGESCHNITTEN, MISST] });
    assert.doesNotMatch(ausgabe, /Abdeckung unlesbar/);
  });
});

test("Ein anderer Lesefehler als abgeschnittenes JSON lässt die Testdatei ebenfalls ungefiltert und wird genannt", ZEITGRENZE, async () => {
  await gemessen("ordner", ({ ausgabe, tests }) => {
    assert.deepEqual(tests, ABGESCHNITTENE_LAEUFT_IMMER);
    assert.equal(unlesbarZeilen(ausgabe, ABGESCHNITTEN).length, 1, ausgabe);
    assert.match(unlesbarZeilen(ausgabe, ABGESCHNITTEN)[0], /EISDIR/);
  });
});
