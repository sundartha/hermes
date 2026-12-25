import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { abdeckungImPlan, testlaufMessen } from "../helpers/abdeckung-im-plan.mjs";

const MUTANT = "4";
const VERWEIS = 'export const ziel = new URL("./ziel.js", import.meta.url);\n';
const ZIEL_DATEI = "src/ui/ziel.js";
const ZIEL_QUELLE = ["globalThis.a = 1;", `void stryMutAct_9fa48("${MUTANT}");`, "function stryMutAct_9fa48() {", "  return false;", "}", ""].join("\n");
const FUEHRT_ZIEL_AUS = ['import { test } from "node:test";', `import "../${ZIEL_DATEI}";`, 'test("führt das Ziel aus", () => {});', ""].join("\n");

function umgebungOhneGit(zusatz) {
  const eintraege = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && name !== "TEIL" && name !== "TEILE");
  return { ...Object.fromEntries(eintraege), ...zusatz };
}

function imRepo(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: umgebungOhneGit({}), encoding: "utf8" }).trim();
}

function legeAn(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

async function messeVerweis(arbeit) {
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, "package.json", JSON.stringify({ type: "module" }));
  legeAn(ordner, "src/ui/verweis.js", VERWEIS);
  legeAn(ordner, ZIEL_DATEI, "export {};\n");
  legeAn(ordner, "test/fuehrt-ziel-aus.test.js", FUEHRT_ZIEL_AUS);
  legeAn(ordner, "test/unbeteiligt.test.js", 'import { test } from "node:test";\ntest("unbeteiligt", () => {});\n');
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  const basis = imRepo(ordner, "rev-parse", "HEAD");
  legeAn(ordner, ZIEL_DATEI, ZIEL_QUELLE);
  const ablage = join(arbeit, "testlauf");
  const lauf = await testlaufMessen({ repo: ordner, basis, dateien: ["test/fuehrt-ziel-aus.test.js", "test/unbeteiligt.test.js"], ablage });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  return (await abdeckungImPlan({ repo: ordner, basis, arbeit: join(arbeit, "plan"), ablage, mutanten: [{ datei: ZIEL_DATEI, kennung: MUTANT }] })).abdeckung;
}

test("Ein Mutant in einer Datei, auf die eine Quelldatei über new URL(…, import.meta.url) verweist, gehört nur zu dem Test, der sie ausführt, nicht ungefiltert zu jedem", async () => {
  const arbeit = realpathSync(mkdtempSync(join(tmpdir(), "mutation-verweis-")));
  try {
    assert.deepEqual(await messeVerweis(arbeit), { "test/fuehrt-ziel-aus.test.js": [MUTANT], "test/unbeteiligt.test.js": [] }, "Ein Verweis über new URL(…, import.meta.url) macht keinen Mutanten zum Kandidaten jeder Testdatei");
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
});

const WIDGET_DATEI = "src/ui/widgets/gemeinsam/ist-objekt.ts";
const WIDGET_QUELLE = [
  "export function istObjekt(wert: unknown): boolean {",
  '  return typeof wert === "object" && wert !== null;',
  "}",
  `void stryMutAct_9fa48("${MUTANT}");`,
  "function stryMutAct_9fa48() {",
  "  return false;",
  "}",
  "",
].join("\n");
const IMPORTIERT_WIDGET_DATEI = ['import { test } from "node:test";', `import { istObjekt } from "../${WIDGET_DATEI}";`, 'test("istObjekt", () => {', "  istObjekt({});", "});", ""].join("\n");

async function messeWidgetDatei(arbeit) {
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, "package.json", JSON.stringify({ type: "module" }));
  legeAn(ordner, WIDGET_DATEI, "export {};\n");
  legeAn(ordner, "test/ist-objekt.test.js", IMPORTIERT_WIDGET_DATEI);
  legeAn(ordner, "test/unbeteiligt.test.js", 'import { test } from "node:test";\ntest("unbeteiligt", () => {});\n');
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  const basis = imRepo(ordner, "rev-parse", "HEAD");
  legeAn(ordner, WIDGET_DATEI, WIDGET_QUELLE);
  const ablage = join(arbeit, "testlauf");
  const lauf = await testlaufMessen({ repo: ordner, basis, dateien: ["test/ist-objekt.test.js", "test/unbeteiligt.test.js"], ablage });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  return (await abdeckungImPlan({ repo: ordner, basis, arbeit: join(arbeit, "plan"), ablage, mutanten: [{ datei: WIDGET_DATEI, kennung: MUTANT }] })).abdeckung;
}

test("Ein Mutant in einer importierten Widget-Datei unter src/ui/widgets/ gehört nur zu dem Test, der sie importiert, nicht ungefiltert zu jedem", async () => {
  const arbeit = realpathSync(mkdtempSync(join(tmpdir(), "mutation-widget-")));
  try {
    assert.deepEqual(await messeWidgetDatei(arbeit), { "test/ist-objekt.test.js": [MUTANT], "test/unbeteiligt.test.js": [] });
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
});
