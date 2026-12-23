import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REGEL = "hermes/wort-nur-in";
const eslint = new ESLint({ cwd: WURZEL, ruleFilter: ({ ruleId }) => ruleId === REGEL });
const EINGANGSDATEIEN = ["src/telephony/anruf-abschluss.ts", "src/telephony/call-termination.ts", "src/telephony/ende-anspruch.ts"];
const ANDERE_DATEIEN = [
  "src/server.js",
  "src/anrufe/routen/api-calls.ts",
  "src/anrufe/routen/voice.ts",
  "src/telephony/call-lifecycle.ts",
  "src/elevenlabs/outbound.js",
  "src/elevenlabs/vorspann-ablauf.ts",
  "src/billing/abrechnung-nachholen.ts",
];
const ENDE_SCHRITTE = ["endeSchreiben", "beanspruchtesEnde", "endeMitAnspruchWennMoeglich", "persistEndWithReason", "persistEndMitErgebnis"];
const HERKUNFT = '"../telephony/anruf-abschluss.ts"';

const endeSchrittMeldungen = (ergebnis) =>
  ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL && meldung.message.startsWith("ende-schritt:"));

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), []);
  return endeSchrittMeldungen(ergebnis);
}

async function istNurImEingangErlaubt(quelltextZu) {
  for (const name of ENDE_SCHRITTE) {
    const quelltext = quelltextZu(name);
    for (const datei of ANDERE_DATEIEN) {
      const gefunden = await meldungen(datei, quelltext);
      assert.notEqual(gefunden.length, 0, `${datei} soll ${name} nicht nennen duerfen: ${quelltext}`);
      assert.match(gefunden[0].message, /^ende-schritt: .*beendeAnruf.*src\/telephony\/anruf-abschluss\.ts/);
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

test("ende-schritt: der Riegel gilt fuer ganz src und findet dort keinen Namen ausserhalb des Eingangs", async () => {
  const konfiguration = await eslint.calculateConfigForFile(resolve(WURZEL, "src/server.js"));
  const [, ...eintraege] = konfiguration.rules[REGEL];
  assert.ok(eintraege.some(({ name }) => name === "ende-schritt"), "der Eintrag ende-schritt soll fuer Dateien unter src/ gelten");
  const ergebnisse = await eslint.lintFiles(["src/**/*.{js,ts}"]);
  const treffer = ergebnisse.flatMap((ergebnis) => endeSchrittMeldungen(ergebnis).map((meldung) => `${ergebnis.filePath}:${meldung.line}`));
  assert.deepEqual(treffer, []);
});
