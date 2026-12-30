import assert from "node:assert/strict";
import { test } from "node:test";

import { skriptLaufGegenTestdatenbank } from "./skript-lauf-pg.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const SKRIPT = "scripts/unlock-tenant.js";
const MANDANT = "t_entsperren";
const GESPERRT_SEIT = "2026-01-01T00:00:00.000Z";
const EXIT_OK = 0;

const MANDANT_SQL = `INSERT INTO tenant (id, status, idp_subject, country, suspended_at) VALUES ($1, 'suspended', $1, 'DE', $2)`;
const STAND_SQL = "SELECT status, suspended_at IS NOT NULL AS gesperrt_seit FROM tenant WHERE id = $1";
const PROTOKOLL_SQL = "SELECT action FROM audit_log WHERE tenant_id = $1";

async function gesperrterMandant() {
  const db = await neueTestdatenbank();
  await db.exec("CREATE ROLE migrations_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE; GRANT CREATE ON SCHEMA public TO migrations_rolle; SET ROLE migrations_rolle;");
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  await makePgStoreMitSperre(runner).init();
  await imMandanten(db, [MANDANT_SQL, [MANDANT, GESPERRT_SEIT]]);
  return db;
}

async function imMandanten(db, [text, werte]) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  return (await db.query(text, werte)).rows;
}

const entsperren = (db) => skriptLaufGegenTestdatenbank(db, [SKRIPT, MANDANT, "--apply"]);

test("unlock-tenant --apply: nach Exit 0 ist der Kunde in der Datenbank aktiv, der Sperrzeitpunkt leer und die Entsperrung protokolliert", async () => {
  const db = await gesperrterMandant();
  const { status, ausgabe } = await entsperren(db);
  assert.equal(status, EXIT_OK, ausgabe);
  assert.deepEqual(await imMandanten(db, [STAND_SQL, [MANDANT]]), [{ status: "active", gesperrt_seit: false }]);
  assert.deepEqual(await imMandanten(db, [PROTOKOLL_SQL, [MANDANT]]), [{ action: "tenant_unlock_cli" }]);
});

for (const [fall, ausloeser] of [
  ["der Status", "BEFORE UPDATE OF status ON tenant"],
  ["der Sperrzeitpunkt", "BEFORE UPDATE OF suspended_at ON tenant"],
]) {
  test(`unlock-tenant --apply: laesst sich ${fall} nicht schreiben, endet das Skript mit Fehlercode und ohne Erfolgsmeldung`, async () => {
    const db = await gesperrterMandant();
    await db.exec(`CREATE FUNCTION verboten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'verboten'; END $$;
      CREATE TRIGGER schreiben_gesperrt ${ausloeser} FOR EACH ROW EXECUTE FUNCTION verboten();`);
    const { status, ausgabe } = await entsperren(db);
    assert.notEqual(status, EXIT_OK, ausgabe);
    assert.doesNotMatch(ausgabe, /entsperrt:/, `ohne gespeicherte Entsperrung darf das Skript keinen Erfolg melden: ${ausgabe}`);
    const [stand] = await imMandanten(db, [STAND_SQL, [MANDANT]]);
    assert.equal(stand.gesperrt_seit, true, "der Sperrzeitpunkt steht noch in der Datenbank");
  });
}
