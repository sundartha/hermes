import { macheAnrufAnlegen, macheAnrufdaten } from "../../src/anrufdaten/eingang.ts";
import { macheAnrufende } from "../../src/anrufe/eingang.ts";
import { anrufZaehlen, macheAbrechnungsdaten } from "../../src/billing/eingang.ts";
import { macheKundendaten } from "../../src/kundendaten/eingang.ts";
import { machePosteingangsdaten } from "../../src/posteingang/eingang.ts";
import { config } from "../../src/config.ts";
import { migrate } from "../../src/db/migrate.ts";
import { createPgPoolRunner, macheSchreibstand, macheSpeicher } from "../../src/store/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { legeDatenbankAn, lokaleDatenbank } from "../ausfallproben/datenbank.mjs";

const SCHEMA_COLUMNS_SQL =
  "SELECT table_name, column_name FROM information_schema.columns " +
  "WHERE table_schema = current_schema()";

export async function readSchemaColumns(db) {
  const { rows } = await db.query(SCHEMA_COLUMNS_SQL);
  const tables = new Map();
  for (const { table_name: table, column_name: column } of rows) {
    if (!tables.has(table)) tables.set(table, new Set());
    tables.get(table).add(column);
  }
  return tables;
}

async function migratedSchemaColumns(adresse) {
  const { runner, close } = await createPgPoolRunner(adresse);
  try {
    return await runner.withClient(async (db) => {
      await migrate(db, BOOTSTRAP_TENANT_ID);
      return readSchemaColumns(db);
    });
  } finally {
    await close();
  }
}

export async function expectedSchemaColumns(localAddress) {
  const url = lokaleDatenbank(localAddress);
  if (!url) {
    throw new Error(
      "HERMES_TEST_POSTGRES_URL muss auf ein Postgres auf localhost oder 127.0.0.1 zeigen - " +
        "dort entsteht die Vergleichsdatenbank fuer das Schema. Nichts geschrieben.",
    );
  }
  const scratch = await legeDatenbankAn(url);
  try {
    return await migratedSchemaColumns(scratch.adresseUeber(scratch.port));
  } finally {
    await scratch.loesche();
  }
}

export function schemaDifferences(expected, actual) {
  const missing = [];
  const unknown = [];
  for (const [table, columns] of expected) {
    const present = actual.get(table);
    if (!present) {
      missing.push(table);
      continue;
    }
    for (const column of columns) if (!present.has(column)) missing.push(`${table}.${column}`);
    for (const column of present) if (!columns.has(column)) unknown.push(`${table}.${column}`);
  }
  return { missing, unknown };
}

const listOrNone = (names) => (names.length === 0 ? "-" : names.join(", "));

function schemaCheck(expected) {
  return async (client) => {
    const { missing, unknown } = schemaDifferences(expected, await readSchemaColumns(client));
    const matches = missing.length === 0 && unknown.length === 0;
    if (matches) return;
    throw new Error(
      `Schema der Zieldatenbank passt nicht zu diesem Checkout (fehlt: ${listOrNone(missing)}; ` +
        `unbekannt: ${listOrNone(unknown)}). Das Skript fuehrt keine DDL aus - vom deployten ` +
        "Commit aus starten. Nichts geschrieben.",
    );
  };
}

export async function openPgStoreWithoutMigration(runner, expected) {
  const schreibstand = macheSchreibstand();
  const store = macheSpeicher(runner, { schreibstand, config, prepareSchema: schemaCheck(expected) });
  await store.init();
  const { nachLaufendenSchreibern } = store;
  const verbindungen = { lesend: runner, schreibend: schreibstand.schreibvorgaenge.laeufer(runner), nachLaufendenSchreibern };
  const anrufdaten = macheAnrufdaten({ ...verbindungen, ...schreibstand });
  return {
    ...store,
    ...macheKundendaten(verbindungen),
    ...anrufdaten,
    ...macheAnrufAnlegen({ runner, schreiber: verbindungen.schreibend, ...schreibstand, anrufZaehlen }),
    ...macheAnrufende({ runner, schreibreihe: schreibstand.schreibreihe, wache: schreibstand.wache }),
    ...machePosteingangsdaten({ ...verbindungen, ...anrufdaten }),
    ...macheAbrechnungsdaten({ runner, schreiber: verbindungen.schreibend }),
  };
}
