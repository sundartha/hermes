import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, migrationenStarten, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { datenbankVorDemAusrollen } from "./datenbank-vor-dem-ausrollen.js";

const ZEITGRENZE = { timeout: 120_000 };
const LETZTE_MIGRATION_DAVOR = 20261229161022;
const ROLLE = "kennzahlen_leser";

const VORHANDEN_SQL = `SELECT
  EXISTS (SELECT FROM pg_namespace WHERE nspname = 'kennzahlen') AS schema,
  EXISTS (SELECT FROM pg_policies WHERE policyname = 'kennzahlen_lesen') AS zeilenregel,
  EXISTS (SELECT FROM pg_roles WHERE rolname = '${ROLLE}') AS rolle`;
const ALTER_ZUGANG_SQL = `CREATE SCHEMA kennzahlen;
  CREATE VIEW kennzahlen.messwerte AS SELECT 'anrufe_heute'::text AS messwert, direction AS richtung,
    ''::text AS ergebnis, ''::text AS ziel, ''::text AS plan, count(*) AS wert FROM call GROUP BY direction;
  CREATE POLICY kennzahlen_lesen ON call FOR SELECT USING (current_user = '${ROLLE}');
  GRANT USAGE ON SCHEMA kennzahlen TO ${ROLLE};
  GRANT SELECT ON kennzahlen.messwerte TO ${ROLLE};`;

const vorhanden = async (db) => (await db.query(VORHANDEN_SQL)).rows[0];

async function alsVerwalter({ db, hermes }, sql) {
  await db.exec(`RESET ROLE; ${sql} SET ROLE ${hermes};`);
}

async function datenbankMitAltemZugang(t) {
  const db = await datenbankVorDemAusrollen(t, LETZTE_MIGRATION_DAVOR, testdatenbankAlsRolleOhneSuperuser);
  const { rows } = await db.query("SELECT current_user AS hermes, current_database() AS name");
  const [{ hermes, name }] = rows;
  await alsVerwalter({ db, hermes }, `CREATE ROLE ${ROLLE} NOLOGIN; GRANT CREATE ON DATABASE "${name}" TO ${hermes};`);
  await db.exec(ALTER_ZUGANG_SQL);
  assert.deepEqual(await vorhanden(db), { schema: true, zeilenregel: true, rolle: true }, "Vorbedingung: der alte Zugang ist eingerichtet");
  return { db, hermes };
}

const darfRolleLoeschen = (datenbank) => alsVerwalter(datenbank, `GRANT ${ROLLE} TO ${datenbank.hermes} WITH ADMIN OPTION;`);

async function rolleLiestAnrufe({ db, hermes }) {
  await db.exec(`SET ROLE ${ROLLE}`);
  try {
    return (await db.query("SELECT id FROM call")).rows.map(({ id }) => id);
  } finally {
    await db.exec(`SET ROLE ${hermes}`);
  }
}

async function legeAnrufAnDenDieRolleLiest(datenbank) {
  await datenbank.db.exec(`BEGIN;
    SELECT set_config('app.current_tenant', '${BOOTSTRAP_TENANT_ID}', true);
    INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
      VALUES ('anruf-1', '${BOOTSTRAP_TENANT_ID}', 'token-1', 'outbound', 'completed', '2026-12-29T09:00:00.000Z');
    COMMIT;
    GRANT SELECT ON call TO ${ROLLE};`);
  assert.deepEqual(await rolleLiestAnrufe(datenbank), ["anruf-1"], "Vorbedingung: die Rolle liest den Anruf");
}

test("Nach dem Ausrollen sind Schema, Zeilenregel und Rolle des alten Kennzahlen-Zugangs weg", ZEITGRENZE, async (t) => {
  const datenbank = await datenbankMitAltemZugang(t);
  await darfRolleLoeschen(datenbank);

  await migrationenStarten(datenbank.db);

  assert.deepEqual(await vorhanden(datenbank.db), { schema: false, zeilenregel: false, rolle: false });
});

test("Darf Hermes die alte Kennzahlen-Rolle nicht löschen, startet es trotzdem, und sie liest keinen Anruf mehr", ZEITGRENZE, async (t) => {
  const datenbank = await datenbankMitAltemZugang(t);
  await legeAnrufAnDenDieRolleLiest(datenbank);

  await migrationenStarten(datenbank.db);

  assert.deepEqual(await vorhanden(datenbank.db), { schema: false, zeilenregel: false, rolle: true });
  assert.deepEqual(await rolleLiestAnrufe(datenbank), []);
});

test("Hat die alte Kennzahlen-Rolle noch ein von Hand vergebenes Recht, startet Hermes trotzdem, und sie liest keinen Anruf mehr", ZEITGRENZE, async (t) => {
  const datenbank = await datenbankMitAltemZugang(t);
  await darfRolleLoeschen(datenbank);
  await legeAnrufAnDenDieRolleLiest(datenbank);

  await migrationenStarten(datenbank.db);

  assert.deepEqual(await vorhanden(datenbank.db), { schema: false, zeilenregel: false, rolle: true });
  assert.deepEqual(await rolleLiestAnrufe(datenbank), []);
});
