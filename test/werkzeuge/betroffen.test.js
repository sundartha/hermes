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
const AUS_DEM_REPO = [".dependency-cruiser.cjs", "test/gemeinsam/ausgelieferte-widgets.js", "test/gemeinsam/hilfe-7235-widgets.js", "test/mcp-draht-pfade.js"];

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

function legeProbeRepoAn(dateien) {
  const repo = mkdtempSync(join(tmpdir(), "betroffen-"));
  for (const [pfad, inhalt] of Object.entries(dateien)) {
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

const repo = legeProbeRepoAn(PROBE_REPO);
after(() => rmSync(repo, { recursive: true, force: true }));

function betroffenIn(ordner, ...dateien) {
  return JSON.parse(execFileSync("node", [join(WURZEL, "tools/pruefen.mjs"), "betroffen", ...dateien], { cwd: ordner, env: umgebung, encoding: "utf8" }));
}

const betroffen = (...dateien) => betroffenIn(repo, ...dateien);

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

const LIEST_RESSOURCE = ["resources", "read"].join("/");
const REGISTRY = "src/ui/registry.ts";

for (const { verhalten, dateien, erwartet } of [
  {
    verhalten: "zu einer Widget-Datei kommt ein Test, der die ausgelieferte Seite selbst über MCP liest, nicht einer, der nur die Liste der Seiten abruft",
    dateien: {
      "test/probe/liest-seite.test.js": `export const ANFRAGE = { method: "${LIEST_RESSOURCE}" };\n`,
      "test/probe/listet-seiten.test.js": 'export const ANFRAGE = { method: "resources/list" };\n',
    },
    erwartet: ["test/probe/liest-seite.test.js"],
  },
  {
    verhalten: "zu einer Widget-Datei kommen die Tests, deren Hilfsdatei die ausgelieferte Seite über MCP liest, auch über mehrere Stufen",
    dateien: {
      "test/probe/draht.js": `export const ANFRAGE = { method: "${LIEST_RESSOURCE}" };\n`,
      "test/probe/seiten.js": 'export { ANFRAGE } from "./draht.js";\n',
      "test/probe/eine-stufe.test.js": 'import { ANFRAGE } from "./draht.js";\n\nexport default ANFRAGE;\n',
      "test/probe/zwei-stufen.test.js": 'import { ANFRAGE } from "./seiten.js";\n\nexport default ANFRAGE;\n',
    },
    erwartet: ["test/probe/eine-stufe.test.js", "test/probe/zwei-stufen.test.js"],
  },
  {
    verhalten: "zu einer Widget-Datei kommen die Tests, die src/ui/registry.ts selbst oder über eine Hilfsdatei importieren, nicht die, die sie nur über ein Servermodul laden",
    dateien: {
      [REGISTRY]: "export const seite = 1;\n",
      "src/mcp/kontext.ts": 'import { seite } from "../ui/registry.ts";\n\nexport const kontext = seite;\n',
      "test/probe/registry-hilfe.js": `export { seite } from "../../${REGISTRY}";\n`,
      "test/probe/registry-direkt.test.js": `import { seite } from "../../${REGISTRY}";\n\nexport default seite;\n`,
      "test/probe/registry-ueber-hilfe.test.js": 'import { seite } from "./registry-hilfe.js";\n\nexport default seite;\n',
      "test/probe/registry-ueber-server.test.js": 'import { kontext } from "../../src/mcp/kontext.ts";\n\nexport default kontext;\n',
    },
    erwartet: ["test/probe/registry-direkt.test.js", "test/probe/registry-ueber-hilfe.test.js"],
  },
]) {
  test(verhalten, (t) => {
    const eigenes = legeProbeRepoAn({ [WIDGET]: PROBE_REPO[WIDGET], ...dateien });
    t.after(() => rmSync(eigenes, { recursive: true, force: true }));
    assert.deepEqual(betroffenIn(eigenes, WIDGET).alle, erwartet);
  });
}
