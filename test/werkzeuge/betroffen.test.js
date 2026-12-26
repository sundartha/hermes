import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

import { schreibeFixtureKarte } from "../helpers/bausteinkarte.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = ".github/workflows/probe.yml";
const QUELLE = "src/utils/betrag.ts";
const WIDGET = "src/ui/widgets/probe/start.ts";
const AUS_DEM_REPO = [".dependency-cruiser.cjs", "test/gemeinsam/ausgelieferte-widgets.js", "test/gemeinsam/hilfe-7235-widgets.js"];

const WORKFLOW_LESER = ["test/probe/liest-namen-backtick.test.js", "test/probe/liest-namen-doppelt.test.js", "test/probe/liest-namen-einfach.test.js", "test/probe/liest-pfad.test.js"];
const WORKFLOW_UEBER_HILFE = "test/probe/nutzt-lesende-hilfe.test.js";
const QUELLE_DIREKT = "test/probe/betrag.test.js";
const QUELLE_UEBER_MODUL = "test/probe/rechnung.test.js";

const PROBE_REPO = {
  [WORKFLOW]: "name: Probe\n",
  ".github/workflows/andere-probe.yml": "name: Andere\n",
  "docs/ungelesen.yml": "titel: Probe\n",
  [QUELLE]: "export const betrag = 1;\n",
  "src/utils/rechnung.ts": 'import { betrag } from "./betrag.ts";\n\nexport const rechnung = betrag;\n',
  [WIDGET]: "export const start = 1;\n",
  "test/probe/liest-pfad.test.js": `const ORT = "../../${WORKFLOW}";\n`,
  "test/probe/liest-namen-doppelt.test.js": 'const NAME = "probe.yml";\n',
  "test/probe/liest-namen-einfach.test.js": "const NAME = 'probe.yml';\n",
  "test/probe/liest-namen-backtick.test.js": "const NAME = `probe.yml`;\n",
  "test/probe/liest-andere.test.js": 'const NAME = "andere-probe.yml";\n',
  "test/probe/lesende-hilfe.js": 'export const NAME = "probe.yml";\n',
  [WORKFLOW_UEBER_HILFE]: 'import { NAME } from "./lesende-hilfe.js";\n\nexport default NAME;\n',
  [QUELLE_DIREKT]: 'import { betrag } from "../../src/utils/betrag.ts";\n\nexport default betrag;\n',
  [QUELLE_UEBER_MODUL]: 'import { rechnung } from "../../src/utils/rechnung.ts";\n\nexport default rechnung;\n',
  "test/probe/nennt-quelle-nur-als-text.test.js": `const TEXT = "${QUELLE}";\n`,
  "test/probe/widget-lader.test.js": 'import { ausgelieferteWidgets } from "../gemeinsam/ausgelieferte-widgets.js";\n\nexport default ausgelieferteWidgets;\n',
  "test/probe/widget-postgres-hilfe.test.js": 'import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";\n\nexport default ausgelieferteWidgets;\n',
};

const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

function legeProbeRepoAn() {
  const repo = mkdtempSync(join(tmpdir(), "betroffen-"));
  for (const [pfad, inhalt] of Object.entries(PROBE_REPO)) {
    mkdirSync(dirname(join(repo, pfad)), { recursive: true });
    writeFileSync(join(repo, pfad), inhalt);
  }
  mkdirSync(join(repo, "test/gemeinsam"), { recursive: true });
  for (const pfad of AUS_DEM_REPO) copyFileSync(join(WURZEL, pfad), join(repo, pfad));
  schreibeFixtureKarte(repo);
  symlinkSync(join(WURZEL, "node_modules"), join(repo, "node_modules"));
  execFileSync("git", ["init", "--quiet"], { cwd: repo, env: umgebung });
  return repo;
}

const repo = legeProbeRepoAn();
after(() => rmSync(repo, { recursive: true, force: true }));

function betroffen(...dateien) {
  return JSON.parse(execFileSync("node", [join(WURZEL, "tools/pruefen.mjs"), "betroffen", ...dateien], { cwd: repo, env: umgebung, encoding: "utf8" }));
}

test("zu einer Workflow-Datei nennt direkt genau die Tests, die Pfad oder Namen als Text lesen, alle dazu die über eine lesende Hilfe", () => {
  assert.deepEqual(betroffen(WORKFLOW), { direkt: WORKFLOW_LESER, alle: [...WORKFLOW_LESER, WORKFLOW_UEBER_HILFE] });
});

test("zu einer TS-Datei kommen nur Tests, die sie importieren, nicht solche, die ihren Pfad als Text nennen", () => {
  assert.deepEqual(betroffen(QUELLE), { direkt: [QUELLE_DIREKT], alle: [QUELLE_DIREKT, QUELLE_UEBER_MODUL] });
});

test("zu einer Nicht-JS-Datei, die kein Test liest, kommen leere Listen und Exit-Code 0", () => {
  assert.deepEqual(betroffen("docs/ungelesen.yml"), { direkt: [], alle: [] });
});

test("bei gemischten Dateien steht jeder Test einmal da, sortiert", () => {
  assert.deepEqual(betroffen(WORKFLOW, "test/probe/lesende-hilfe.js", QUELLE), {
    direkt: [QUELLE_DIREKT, ...WORKFLOW_LESER, WORKFLOW_UEBER_HILFE],
    alle: [QUELLE_DIREKT, ...WORKFLOW_LESER, WORKFLOW_UEBER_HILFE, QUELLE_UEBER_MODUL],
  });
});

test("zu einer Widget-Datei kommen die Tests, die Widgets über den gemeinsamen Lader oder die Postgres-Hilfe laden", () => {
  assert.deepEqual(betroffen(WIDGET).alle, ["test/probe/widget-lader.test.js", "test/probe/widget-postgres-hilfe.test.js"]);
});
