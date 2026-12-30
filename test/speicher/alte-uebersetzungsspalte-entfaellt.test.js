import assert from "node:assert/strict";
import { test } from "node:test";

import { datenbankVorDemAusrollen } from "../gemeinsam/datenbank-vor-dem-ausrollen.js";
import { migrationenStarten, neueHermesDatenbank, testdatenbankAlsRolleOhneSuperuser, schemaErneutAnwenden } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 120_000 };
const LETZTE_MIGRATION_DAVOR = 20261230151243;
const KUNDE = "kunde-a";

const BESTAND_ANLEGEN = `INSERT INTO tenant (id, status) VALUES ('${KUNDE}', 'active');
  INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
    VALUES ('anruf-1', '${KUNDE}', 'token-1', 'outbound', 'completed', '2026-12-30T09:00:00.000Z');
  INSERT INTO zusammenfassung_uebersetzt (call_id, tenant_id, sprache, texte)
    VALUES ('anruf-1', '${KUNDE}', 'de', '{"Moved.":"Verlegt."}');`;

const ALTE_SPALTE_SQL = `SELECT column_name FROM information_schema.columns
  WHERE table_name = 'zusammenfassung_uebersetzt' AND column_name = 'text'`;

const alteSpalte = async (db) => (await db.query(ALTE_SPALTE_SQL)).rows.map((zeile) => zeile.column_name);

test("Startet Hermes auf einer Datenbank im Stand davor, ist die alte Spalte text der übersetzten Ergebnisse weg, und die gespeicherte Übersetzung steht unverändert da", ZEITGRENZE, async (t) => {
  const db = await datenbankVorDemAusrollen(t, LETZTE_MIGRATION_DAVOR, testdatenbankAlsRolleOhneSuperuser);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  await db.exec(BESTAND_ANLEGEN);
  assert.deepEqual(await alteSpalte(db), ["text"], "Vorbedingung: vor dem Ausrollen gibt es die alte Spalte");

  await migrationenStarten(db);

  assert.deepEqual(await alteSpalte(db), [], "alte Spalte nach dem Ausrollen");
  const { rows } = await db.query("SELECT call_id, sprache, texte FROM zusammenfassung_uebersetzt");
  assert.deepEqual(rows, [{ call_id: "anruf-1", sprache: "de", texte: { "Moved.": "Verlegt." } }]);
});

test("Wendet Hermes alle Migrationen noch einmal an, bleibt die alte Spalte text der übersetzten Ergebnisse weg", ZEITGRENZE, async () => {
  const db = await neueHermesDatenbank();

  await schemaErneutAnwenden(db);

  assert.deepEqual(await alteSpalte(db), [], "alte Spalte nach dem Wiederholungslauf");
});
