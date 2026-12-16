import assert from "node:assert/strict";
import { test } from "node:test";

async function istObjektLaden() {
  const modul = await import("../../src/ui/widgets/gemeinsam/ist-objekt.ts").catch(() => ({}));
  assert.equal(typeof modul.istObjekt, "function", "src/ui/widgets/gemeinsam/ist-objekt.ts stellt istObjekt bereit, die erste gemeinsame Widget-Datei");
  return modul.istObjekt;
}

const FAELLE = [
  ["{}", {}, true],
  ["[]", [], true],
  ["null", null, false],
  ["undefined", undefined, false],
  ["0", 0, false],
  ['""', "", false],
  ['"x"', "x", false],
];

for (const [name, wert, erwartet] of FAELLE) {
  test(`istObjekt(${name}) ist ${erwartet}`, async () => {
    const istObjekt = await istObjektLaden();
    assert.equal(istObjekt(wert), erwartet);
  });
}
