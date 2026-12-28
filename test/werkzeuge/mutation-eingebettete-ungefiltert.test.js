import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { gelaufen, messen, mitProbe, mutationNachMessung, TESTLAUF, TESTLAUF_IMPORTIERT_TESTDATEI, testsJeFehler, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const IMPORTREGELN = { ".dependency-cruiser.cjs": readFileSync(new URL("../../.dependency-cruiser.cjs", import.meta.url), "utf8") };
const UNBETEILIGT = 'import { test } from "node:test";\ntest("unbeteiligt", () => {});\n';
const FUEHRT_ZIEL_AUS = ['import { test } from "node:test";', 'import "../src/ui/ziel.js";', 'test("führt das Ziel aus", () => {});', ""].join("\n");
const IMPORTIERT_WIDGET_DATEI = ['import { test } from "node:test";', 'import { istObjekt } from "../src/ui/widgets/gemeinsam/ist-objekt.ts";', 'test("istObjekt", () => {', "  istObjekt({});", "});", ""].join("\n");
const WIDGET_QUELLE = ["export function istObjekt(wert: unknown): boolean {", '  return typeof wert === "object" && wert !== null;', "}", ""].join("\n");

for (const { verhalten, vorher, nachher, erwartet } of [
  {
    verhalten: "Zu einem Mutanten in einer Datei, auf die eine Quelldatei über new URL(…, import.meta.url) verweist, läuft nur der Test, der sie ausführt",
    vorher: { "src/ui/verweis.js": 'export const ziel = new URL("./ziel.js", import.meta.url);\n', "src/ui/ziel.js": "export {};\n", "test/fuehrt-ziel-aus.test.js": FUEHRT_ZIEL_AUS },
    nachher: { "src/ui/ziel.js": "globalThis.a = true;\n" },
    erwartet: "test/fuehrt-ziel-aus.test.js",
  },
  {
    verhalten: "Zu einem Mutanten in einer importierten Widget-Datei unter src/ui/widgets/ läuft nur der Test, der sie importiert",
    vorher: { ...IMPORTREGELN, "src/ui/widgets/gemeinsam/ist-objekt.ts": "export {};\n", "test/ist-objekt.test.js": IMPORTIERT_WIDGET_DATEI },
    nachher: { "src/ui/widgets/gemeinsam/ist-objekt.ts": WIDGET_QUELLE },
    erwartet: "test/ist-objekt.test.js",
  },
]) {
  test(verhalten, ZEITGRENZE, async () => {
    await mitProbe({ vorher: { ...vorher, "test/unbeteiligt.test.js": UNBETEILIGT }, nachher }, async (probe) => {
      const { status, ausgabe } = await messen(probe, [erwartet, "test/unbeteiligt.test.js"]);
      assert.equal(status, 0, ausgabe);
      await mutationNachMessung(probe);
      assert.deepEqual([...new Set(gelaufen(probe).map(({ testdatei }) => testdatei))], [erwartet]);
    });
  });
}

const START = "src/ui/widgets/probe/start.ts";
const ENDE = "src/ui/widgets/probe/ende.ts";
const LIEST_RESSOURCE = ["resources", "read"].join("/");
const WIDGET_LADER = `import { buildSync } from "esbuild";
import vm from "node:vm";
export const METHODE = "${LIEST_RESSOURCE}";
export function ausgeliefertesWidget(datei) {
  const { outputFiles } = buildSync({ absWorkingDir: process.cwd(), entryPoints: [datei], bundle: true, write: false, format: "iife", globalName: "Widget" });
  return vm.runInNewContext(outputFiles[0].text + "; Widget", {});
}
`;
const widget = (name, ausdruck) => `export function ${name}(): number {\n  return ${ausdruck};\n}\n`;
const prueftAusgeliefert = (datei, name, wert) => `import assert from "node:assert/strict";
import { test } from "node:test";
import { ausgeliefertesWidget } from "./gemeinsam/ausgelieferte-widgets.js";
test("ausgeliefertes Widget", () => assert.equal(ausgeliefertesWidget("${datei}").${name}(), ${wert}));
`;
const importiert = (datei, name) => `import { test } from "node:test";
import { ${name} } from "../${datei}";
test("importiertes Widget", () => void ${name}());
`;

test("Prüft ein Test nur das ausgelieferte, gebündelte Widget, tötet er einen Fehler in dessen Quelldatei", ZEITGRENZE, async () => {
  const vorher = {
    ...IMPORTREGELN,
    [START]: widget("start", "42"),
    [TESTLAUF]: TESTLAUF_IMPORTIERT_TESTDATEI,
    "test/gemeinsam/ausgelieferte-widgets.js": WIDGET_LADER,
    "test/ausgeliefert.test.js": prueftAusgeliefert(START, "start", 42),
  };
  await mitProbe({ vorher, nachher: { [START]: widget("start", "40 + 2") } }, async (probe) => {
    const { status, ausgabe } = await messen(probe, ["test/ausgeliefert.test.js"]);
    assert.equal(status, 0, ausgabe);
    const { ergebnisse } = await mutationNachMessung(probe);
    assert.deepEqual(ergebnisse.map(({ stelle, ergebnis, test: toeter }) => ({ stelle, ergebnis, toeter })), [{ stelle: `${START}:2`, ergebnis: "getötet", toeter: "test/ausgeliefert.test.js" }]);
  });
});

test("Zu einem Fehler in einer Widget-Datei laufen nur die Tests, die genau diese Datei importieren oder ausgelieferte Widgets laden; ein anderer läuft auch ohne Messung nicht", ZEITGRENZE, async () => {
  const vorher = {
    ...IMPORTREGELN,
    [START]: widget("start", "42"),
    [ENDE]: widget("ende", "7"),
    "test/gemeinsam/ausgelieferte-widgets.js": WIDGET_LADER,
    "test/ausgeliefert.test.js": prueftAusgeliefert(START, "start", 42),
    "test/ende.test.js": importiert(ENDE, "ende"),
    "test/start.test.js": importiert(START, "start"),
    "test/ungemessen.test.js": UNBETEILIGT,
  };
  await mitProbe({ vorher, nachher: { [START]: widget("start", "40 + 2"), [ENDE]: widget("ende", "14 / 2") } }, async (probe) => {
    const { status, ausgabe } = await messen(probe, ["test/ausgeliefert.test.js", "test/ende.test.js", "test/start.test.js"]);
    assert.equal(status, 0, ausgabe);
    await mutationNachMessung(probe);
    assert.deepEqual(testsJeFehler(probe), {
      "return 40 - 2;": ["test/ausgeliefert.test.js", "test/start.test.js"],
      "return 14 * 2;": ["test/ausgeliefert.test.js", "test/ende.test.js"],
    });
  });
});
