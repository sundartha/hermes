import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const pruefe = regelMeldungen("hermes-kontext/nur-in-der-transaktion");
const DATEIEN = [
  "src/anrufdaten/rueckfrage.ts",
  "src/consult/rueckfrage-lesen.ts",
  "src/posteingang/abruf-sql.ts",
  "src/anrufe/fristen-sql.ts",
  "src/anrufdaten/aktive-anrufe-sql.ts",
  "src/anrufdaten/anruf-export-sql.ts",
  "src/anrufe/anrufende-sql.ts",
  "src/billing/anrufkosten-ablage.ts",
  "src/billing/ueber-alle-kunden.ts",
  "src/store/speicher-aufbau.ts",
  "src/billing/nutzung-ablage.ts",
  "src/anrufdaten/anruf-felder.ts",
  "src/db/migrate.ts",
  "src/kundendaten/handy-verbinden.ts",
  "src/nummern/plattform-nutzung.ts",
];
const MELDUNG = /Kundenkontext.*nur innerhalb der Transaktion/;
const FUER_DIE_SITZUNG = "export const K = `SELECT set_config('app.current_tenant', $1, false)`;\n";
const FUER_DIE_SITZUNG_IN_ANFUEHRUNG = "export const K = \"SELECT set_config('app.current_tenant', $1, false)\";\n";
const FUER_DIE_TRANSAKTION = "export const K = `SELECT set_config('app.current_tenant', $1, true)`;\n";

const meldungen = async (datei, quelltext) => (await pruefe(datei, quelltext)).filter((meldung) => MELDUNG.test(meldung.message));

test("kundenkontext: ein Kundenkontext für die ganze Sitzung ist im ganzen Speicher, in den Kundendaten, in den Anrufdaten, bei der Rückfrage, im Posteingang, im Bereich Anrufe, bei den Nummern, in der Abrechnung und in der Migration rot", async () => {
  for (const datei of DATEIEN) {
    assert.equal((await meldungen(datei, FUER_DIE_SITZUNG)).length, 1, `${datei}: Vorlage`);
    assert.equal((await meldungen(datei, FUER_DIE_SITZUNG_IN_ANFUEHRUNG)).length, 1, `${datei}: Zeichenkette`);
  }
});

test("kundenkontext: ein Kundenkontext nur für die Transaktion bleibt im Speicher, in den Kundendaten, in den Anrufdaten, bei der Rückfrage, im Posteingang, im Bereich Anrufe, bei den Nummern, in der Abrechnung und in der Migration erlaubt", async () => {
  for (const datei of DATEIEN) assert.deepEqual(await meldungen(datei, FUER_DIE_TRANSAKTION), [], datei);
});
