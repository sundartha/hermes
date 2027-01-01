import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const DATEI = "src/anrufdaten/rueckfrage.ts";

for (const { zugriff, regel } of [
  { zugriff: "Date.now()", regel: "no-restricted-properties" },
  { zugriff: "new Date()", regel: "no-restricted-syntax" },
  { zugriff: "setTimeout(() => {}, 5)", regel: "no-restricted-globals" },
])
  test(`Lint lehnt ${zugriff} in den Anrufdaten ab: die Uhr kommt als Wert vom Aufrufer`, async () => {
    const gefunden = await regelMeldungen(regel)(DATEI, `export const jetzt = () => ${zugriff};\n`);
    assert.equal(gefunden.length, 1, `genau eine Meldung, bekam: ${JSON.stringify(gefunden)}`);
    assert.match(gefunden[0].message, /Uhr als Wert übergeben/);
  });
