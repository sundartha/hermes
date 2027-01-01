import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const DATEI = "src/billing/metering.ts";
const pruefe = regelMeldungen("hermes/speicher-fassade");

const hineingereicht = (zugriff) => `export const a = (store) => ${zugriff};\n`;
const selbstImportiert = (zugriff) => `import * as store from "../store/eingang.js";\nexport const a = () => ${zugriff};\n`;

async function gemeldet(quelltext) {
  const gefunden = await pruefe(DATEI, quelltext);
  return gefunden.map(({ message }) => message);
}

test("Lint erlaubt store.rueckfrageGelesen am hineingereichten Speicher, der Server legt die Anrufdaten dazu", async () => {
  assert.deepEqual(await gemeldet(hineingereicht('store.rueckfrageGelesen("call_1", "kunde_1", null)')), []);
});

test("Lint erlaubt store.leseVerbindung am selbst importierten Speicher, denn der Speicher exportiert sie", async () => {
  assert.deepEqual(await gemeldet(selbstImportiert("store.leseVerbindung")), []);
});

for (const { lage, quelltext, name } of [
  { lage: "am hineingereichten Speicher einen Namen, den es nirgends gibt", quelltext: hineingereicht('store.erfunden("call_1")'), name: "erfunden" },
  {
    lage: "am selbst importierten Speicher eine Funktion der Anrufdaten, die dort im Betrieb fehlt",
    quelltext: selbstImportiert('store.rueckfrageGelesen("call_1", "kunde_1", null)'),
    name: "rueckfrageGelesen",
  },
])
  test(`Lint lehnt ${lage}, ab: ${name}`, async () => {
    const meldungen = await gemeldet(quelltext);
    assert.equal(meldungen.length, 1, `genau eine Meldung, bekam: ${JSON.stringify(meldungen)}`);
    assert.match(meldungen[0], new RegExp(`^${name} `));
  });
