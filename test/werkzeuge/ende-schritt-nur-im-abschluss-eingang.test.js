import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const meldungen = regelMeldungen("hermes/wort-nur-in", "ende-schritt");
const EINGANGSDATEIEN = ["src/anrufe/anruf-abschluss.ts", "src/anrufe/call-termination.ts", "src/anrufe/ende-anspruch.ts"];
const ANDERE_DATEIEN = [
  "src/server.ts",
  "src/anrufe/routen/api-calls.ts",
  "src/anrufe/routen/voice.ts",
  "src/anrufe/call-lifecycle.ts",
  "src/elevenlabs/gespraech-beenden.ts",
  "src/anrufe/vorspann-ablauf.ts",
  "src/billing/abrechnung-nachholen.ts",
];
const ENDE_SCHRITTE = ["endeSchreiben", "beanspruchtesEnde", "endeMitAnspruchWennMoeglich", "persistEndWithReason", "persistEndMitErgebnis"];
const HERKUNFT = '"../anrufe/anruf-abschluss.ts"';

async function istNurImEingangErlaubt(quelltextZu) {
  for (const name of ENDE_SCHRITTE) {
    const quelltext = quelltextZu(name);
    for (const datei of ANDERE_DATEIEN) {
      const gefunden = await meldungen(datei, quelltext);
      assert.notEqual(gefunden.length, 0, `${datei} soll ${name} nicht nennen duerfen: ${quelltext}`);
      assert.match(gefunden[0].message, /^ende-schritt: .*beendeAnruf.*src\/anrufe\/anruf-abschluss\.ts/);
    }
    for (const datei of EINGANGSDATEIEN) assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}: ${quelltext}`);
  }
}

test("ende-schritt: einen Import samt Aufruf gibt es nur im Abschluss-Eingang", async () => {
  await istNurImEingangErlaubt((name) => `import { ${name} } from ${HERKUNFT};\nexport const a = (call) => ${name}(call, {}, {});\n`);
});

test("ende-schritt: einen umbenannten Import gibt es nur im Abschluss-Eingang", async () => {
  await istNurImEingangErlaubt((name) => `import { ${name} as schreibe } from ${HERKUNFT};\nexport const a = (call) => schreibe(call, {}, {});\n`);
});

test("ende-schritt: einen Wiederexport gibt es nur im Abschluss-Eingang", async () => {
  await istNurImEingangErlaubt((name) => `export { ${name} as schreibe } from ${HERKUNFT};\n`);
});

test("ende-schritt: einen Zugriff ueber den Namensraum gibt es nur im Abschluss-Eingang", async () => {
  await istNurImEingangErlaubt((name) => `import * as abschluss from ${HERKUNFT};\nexport const a = [abschluss.${name}, abschluss["${name}"]];\n`);
});
