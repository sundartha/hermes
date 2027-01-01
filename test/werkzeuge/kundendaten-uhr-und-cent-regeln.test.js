import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const DATEI = "src/kundendaten/handy-verbinden.ts";
const UHR_KOMMT_VOM_AUFRUFER = /Uhr als Wert übergeben/;
const CENT_NUR_UEBER_DIE_BUCHUNG = /Cent-Stände schreiben nur bookCents und applyCreditCents/;

for (const [fall, regel, quelltext, meldung] of [
  ["Date.now()", "no-restricted-properties", "export const jetzt = () => Date.now();\n", UHR_KOMMT_VOM_AUFRUFER],
  ["new Date()", "no-restricted-syntax", "export const jetzt = () => new Date();\n", UHR_KOMMT_VOM_AUFRUFER],
  ["setTimeout", "no-restricted-globals", "export const spaeter = (arbeit) => setTimeout(arbeit, 5);\n", UHR_KOMMT_VOM_AUFRUFER],
  ["sleep", "no-restricted-imports", 'import { sleep } from "../utils/eingang.ts";\nexport const warte = () => sleep(5);\n', UHR_KOMMT_VOM_AUFRUFER],
  ["ein von Hand gesetzter Cent-Stand", "no-restricted-syntax", "export const setze = (stand) => { stand.costCents = 5; };\n", CENT_NUR_UEBER_DIE_BUCHUNG],
])
  test(`In den Kundendaten ist ${fall} im Lint rot, wie im Speicher`, async () => {
    const gefunden = (await regelMeldungen(regel)(DATEI, quelltext)).map(({ message }) => message);
    assert.equal(gefunden.length, 1, `genau eine Meldung, bekam: ${JSON.stringify(gefunden)}`);
    assert.match(gefunden[0], meldung);
  });
