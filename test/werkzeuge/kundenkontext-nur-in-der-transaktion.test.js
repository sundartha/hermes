import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const DATEIEN = [
  "src/store/aktive-anrufe-sql.js",
  "src/store/anruf-export-sql.ts",
  "src/store/anrufe.js",
  "src/store/anrufkosten-sql.ts",
  "src/store/offene-sprachminuten-sql.ts",
];
const MELDUNG = /Kundenkontext.*nur innerhalb der Transaktion/;
const FUER_DIE_SITZUNG = "export const K = `SELECT set_config('app.current_tenant', $1, false)`;\n";
const FUER_DIE_SITZUNG_IN_ANFUEHRUNG = "export const K = \"SELECT set_config('app.current_tenant', $1, false)\";\n";
const FUER_DIE_TRANSAKTION = "export const K = `SELECT set_config('app.current_tenant', $1, true)`;\n";

const kontextMeldungen = (ergebnis) => ergebnis.messages.filter((meldung) => MELDUNG.test(meldung.message));

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), [], datei);
  return kontextMeldungen(ergebnis);
}

test("kundenkontext: ein Kundenkontext für die ganze Sitzung ist in jeder der fünf Speicherdateien rot", async () => {
  for (const datei of DATEIEN) {
    assert.equal((await meldungen(datei, FUER_DIE_SITZUNG)).length, 1, `${datei}: Vorlage`);
    assert.equal((await meldungen(datei, FUER_DIE_SITZUNG_IN_ANFUEHRUNG)).length, 1, `${datei}: Zeichenkette`);
  }
});

test("kundenkontext: ein Kundenkontext nur für die Transaktion bleibt in den fünf Speicherdateien erlaubt", async () => {
  for (const datei of DATEIEN) assert.deepEqual(await meldungen(datei, FUER_DIE_TRANSAKTION), [], datei);
});

test("kundenkontext: keine der fünf Speicherdateien setzt heute den Kundenkontext für die ganze Sitzung", async () => {
  const ergebnisse = await eslint.lintFiles(DATEIEN.map((datei) => resolve(WURZEL, datei)));
  const funde = ergebnisse.flatMap((ergebnis) =>
    kontextMeldungen(ergebnis).map((meldung) => `${ergebnis.filePath.slice(WURZEL.length + 1)}:${meldung.line}`),
  );
  assert.deepEqual(funde, []);
});
