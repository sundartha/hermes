import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { abdeckungImPlan, testlaufMessen } from "../helpers/abdeckung-im-plan.mjs";

const AUSFUEHRBAR = 0o755;
const MUTANT = "4";
const KATALOG = 'export const eingebettet = new URL("./eingebettet.js", import.meta.url);\n';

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

function programm(pfad, zeilen) {
  writeFileSync(pfad, ["#!/bin/sh", ...zeilen, ""].join("\n"));
  chmodSync(pfad, AUSFUEHRBAR);
}

function messe(arbeit) {
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, "src/ui/katalog.js", KATALOG);
  legeAn(ordner, "src/ui/eingebettet.js", "globalThis.a = 1;\n");
  legeAn(ordner, "test/unbeteiligt.test.js", "export default 1;\n");
  legeAn(ordner, "test/anderer.test.js", "export default 2;\n");
  legeAn(ordner, "package.json", JSON.stringify({ type: "module" }));
  legeAn(ordner, "test/testbaenke-run.mjs", "");
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  const basis = imRepo(ordner, "rev-parse", "HEAD");
  legeAn(ordner, "src/ui/eingebettet.js", `globalThis.a = 1;\nvoid stryMutAct_9fa48("${MUTANT}");\n`);
  mkdirSync(join(ordner, "node_modules/.bin"), { recursive: true });
  programm(join(ordner, "node_modules/.bin/depcruise"), ["echo depcruise darf nicht laufen >&2", "exit 1"]);
  const ablage = join(arbeit, "testlauf");
  const lauf = testlaufMessen({ repo: ordner, basis, dateien: ["test/anderer.test.js", "test/unbeteiligt.test.js"], ablage });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  return abdeckungImPlan({ repo: ordner, basis, arbeit: join(arbeit, "plan"), ablage, mutanten: [{ datei: "src/ui/eingebettet.js", kennung: MUTANT }] }).abdeckung;
}

test("Ein Mutant in einem eingebetteten Skript ist Kandidat jeder Testdatei, auch ohne depcruise", () => {
  const arbeit = realpathSync(mkdtempSync(join(tmpdir(), "mutation-ungefiltert-")));
  try {
    assert.deepEqual(messe(arbeit), { "test/anderer.test.js": [MUTANT], "test/unbeteiligt.test.js": [MUTANT] });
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

function messeWidgetDatei(arbeit) {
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
  const lauf = testlaufMessen({ repo: ordner, basis, dateien: ["test/ist-objekt.test.js", "test/unbeteiligt.test.js"], ablage });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  return abdeckungImPlan({ repo: ordner, basis, arbeit: join(arbeit, "plan"), ablage, mutanten: [{ datei: WIDGET_DATEI, kennung: MUTANT }] }).abdeckung;
}

test("Ein Mutant in einer importierten Widget-Datei unter src/ui/widgets/ gehört nur zu dem Test, der sie importiert, nicht ungefiltert zu jedem", () => {
  const arbeit = realpathSync(mkdtempSync(join(tmpdir(), "mutation-widget-")));
  try {
    assert.deepEqual(messeWidgetDatei(arbeit), { "test/ist-objekt.test.js": [MUTANT], "test/unbeteiligt.test.js": [] });
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
});
