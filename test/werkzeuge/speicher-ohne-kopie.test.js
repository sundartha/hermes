import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const SPEICHER = [
  "src/store.js",
  "src/store/pg.js",
  "src/store/anrufe.js",
  "src/store/nutzung-pg.js",
  "src/store/mandant-anlegen-sql.ts",
  "src/store/zustand/mandant.ts",
];
const AUSSERHALB = ["src/boot.js", "test/helpers/inbound-router-harness.js"];
const GELTUNGSBEREICH = ["src/store.js", "src/store/**/*.{js,ts}"];
const MELDUNG = /Datenbank ist der einzige Ort für Kundendaten/;
const VERBOTEN = [
  "hydrate",
  "hydrateTenant",
  "hydratedCostCents",
  "hydratedMicroCents",
  "save",
  "flush",
  "flushChain",
  "flushNow",
  "einreihen",
  "drainFlushes",
  "letzterFlushGelungen",
  "lastFlushError",
  "load",
  "requireState",
  "zustandNachladen",
];
const ERLAUBT = ["speichern", "schreibvorgaengeAbwarten", "kostenCentAusZeile", "mikroCentAusZeile", "geladen"];

const alsFunktion = (name) => `export function ${name}() {\n  return 1;\n}\n`;
const alsEigenschaft = (name) => `export const speicher = { ${name}: () => 1 };\n`;
const alsAufruf = (name) => `export const ergebnis = (speicher) => speicher.${name}();\n`;
const FORMEN = { Funktion: alsFunktion, Eigenschaft: alsEigenschaft, Aufruf: alsAufruf };

const kopieMeldungen = (ergebnis) => ergebnis.messages.filter((meldung) => MELDUNG.test(meldung.message));

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), [], datei);
  return kopieMeldungen(ergebnis);
}

test("speicher-ohne-kopie: jeder Name für Gesamtladen oder Sammelschreiben ist im Speicher rot, als Funktion, Eigenschaft und Aufruf", async () => {
  for (const datei of SPEICHER) {
    for (const name of VERBOTEN) {
      for (const [form, quelltext] of Object.entries(FORMEN)) {
        assert.ok((await meldungen(datei, quelltext(name))).length >= 1, `${datei}: ${name} als ${form}`);
      }
    }
  }
});

test("speicher-ohne-kopie: verwandte Namen für einzelnes Schreiben und Umrechnen bleiben im Speicher erlaubt", async () => {
  for (const datei of SPEICHER) {
    for (const name of ERLAUBT) {
      for (const [form, quelltext] of Object.entries(FORMEN)) {
        assert.deepEqual(await meldungen(datei, quelltext(name)), [], `${datei}: ${name} als ${form}`);
      }
    }
  }
});

test("speicher-ohne-kopie: außerhalb des Speichers greift die Regel nicht, etwa bei Attrappen mit eigenem load", async () => {
  for (const datei of AUSSERHALB) {
    assert.deepEqual(await meldungen(datei, alsEigenschaft("load")), [], datei);
  }
});

test("speicher-ohne-kopie: der Speicher enthält heute keinen Namen für Gesamtladen oder Sammelschreiben", async () => {
  const ergebnisse = await eslint.lintFiles(GELTUNGSBEREICH);
  const funde = ergebnisse.flatMap((ergebnis) =>
    kopieMeldungen(ergebnis).map((meldung) => `${ergebnis.filePath.slice(WURZEL.length + 1)}:${meldung.line}`),
  );
  assert.deepEqual(funde, []);
});
