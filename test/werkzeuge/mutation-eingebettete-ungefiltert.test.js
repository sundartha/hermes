import assert from "node:assert/strict";
import { test } from "node:test";

import { gelaufen, messen, mitProbe, mutationNachMessung, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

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
    vorher: { "src/ui/widgets/gemeinsam/ist-objekt.ts": "export {};\n", "test/ist-objekt.test.js": IMPORTIERT_WIDGET_DATEI },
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
