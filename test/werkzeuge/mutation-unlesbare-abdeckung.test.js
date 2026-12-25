import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { abdeckungImPlan, saubereUmgebung, testlaufMessen } from "../helpers/abdeckung-im-plan.mjs";

const ABGESCHNITTEN = "test/abgeschnitten.test.js";
const QUELLE = [
  "const stryMutAct_9fa48 = () => false;",
  "export function eins() {",
  '  return stryMutAct_9fa48("1") ? 0 : 1;',
  "}",
  "export function zwei() {",
  '  return stryMutAct_9fa48("2") ? 0 : 2;',
  "}",
  "",
].join("\n");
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
const TESTDATEIEN = { [ABGESCHNITTEN]: ABGESCHNITTEN_INHALT, "test/keins.test.js": LAEDT_NUR, "test/misst.test.js": RUFT_EINS };

function imRepo(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: saubereUmgebung(), encoding: "utf8" }).trim();
}

function legeAn(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function probeRepo(arbeit) {
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, "package.json", JSON.stringify({ type: "module" }));
  legeAn(ordner, "src/quelle.mjs", "export {};\n");
  for (const [datei, inhalt] of Object.entries(TESTDATEIEN)) legeAn(ordner, datei, inhalt);
  legeAn(ordner, "test/testbaenke-run.mjs", "");
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  const basis = imRepo(ordner, "rev-parse", "HEAD");
  legeAn(ordner, "src/quelle.mjs", QUELLE);
  return { ordner, basis };
}

async function zaehlen(rest, pruefe) {
  const arbeit = realpathSync(mkdtempSync(join(tmpdir(), "mutation-unlesbar-")));
  const vorher = process.env.REST;
  try {
    const { ordner, basis } = probeRepo(arbeit);
    const ablage = join(arbeit, "testlauf");
    process.env.REST = rest;
    const lauf = await testlaufMessen({ repo: ordner, basis, dateien: Object.keys(TESTDATEIEN), ablage });
    const abdeckung = async () => (await abdeckungImPlan({ repo: ordner, basis, arbeit: join(arbeit, "plan"), ablage, mutanten: [{ datei: "src/quelle.mjs", kennung: "1" }, { datei: "src/quelle.mjs", kennung: "2" }] })).abdeckung;
    await pruefe({ status: lauf.status, ausgabe: lauf.ausgabe, abdeckung });
  } finally {
    if (vorher === undefined) delete process.env.REST;
    else process.env.REST = vorher;
    rmSync(arbeit, { recursive: true, force: true });
  }
}

const unlesbarZeilen = (ausgabe, datei) => ausgabe.split("\n").filter((zeile) => zeile.includes(datei) && zeile.includes("Abdeckung unlesbar"));

test("Eine abgeschnittene Abdeckungsdatei lässt die Testdatei ungefiltert und wird genannt; die übrigen werden gemessen", async () => {
  await zaehlen('{"result":[{"scriptId":"7"', async ({ status, ausgabe, abdeckung }) => {
    assert.equal(status, 0, ausgabe);
    assert.deepEqual(await abdeckung(), { [ABGESCHNITTEN]: null, "test/keins.test.js": [], "test/misst.test.js": ["1"] });
    assert.equal(unlesbarZeilen(ausgabe, ABGESCHNITTEN).length, 1, ausgabe);
    assert.match(unlesbarZeilen(ausgabe, ABGESCHNITTEN)[0], new RegExp(`^${ABGESCHNITTEN}: Abdeckung unlesbar \\(.+\\), ungefiltert$`));
    assert.deepEqual(unlesbarZeilen(ausgabe, "test/keins.test.js"), []);
    assert.deepEqual(unlesbarZeilen(ausgabe, "test/misst.test.js"), []);
  });
});

test("Eine leere Abdeckungsdatei zählt wie eine abgeschnittene", async () => {
  await zaehlen("", async ({ status, ausgabe, abdeckung }) => {
    assert.equal(status, 0, ausgabe);
    assert.equal((await abdeckung())[ABGESCHNITTEN], null);
    assert.equal(unlesbarZeilen(ausgabe, ABGESCHNITTEN).length, 1, ausgabe);
  });
});

test("Lesbare Abdeckungsdateien werden gemessen, ohne Meldung", async () => {
  await zaehlen('{"result":[]}', async ({ status, ausgabe, abdeckung }) => {
    assert.equal(status, 0, ausgabe);
    assert.deepEqual(await abdeckung(), { [ABGESCHNITTEN]: ["1"], "test/keins.test.js": [], "test/misst.test.js": ["1"] });
    assert.doesNotMatch(ausgabe, /Abdeckung unlesbar/);
  });
});

test("Ein anderer Lesefehler als abgeschnittenes JSON lässt die Testdatei ebenfalls ungefiltert und wird genannt", async () => {
  await zaehlen("ordner", async ({ status, ausgabe, abdeckung }) => {
    assert.equal(status, 0, ausgabe);
    assert.equal((await abdeckung())[ABGESCHNITTEN], null);
    assert.equal(unlesbarZeilen(ausgabe, ABGESCHNITTEN).length, 1, ausgabe);
    assert.match(unlesbarZeilen(ausgabe, ABGESCHNITTEN)[0], /EISDIR/);
  });
});
