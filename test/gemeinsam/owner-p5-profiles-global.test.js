import { test } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { applySchema } from "../../src/db/migrate.ts";

test("P5: Migration owner-keyed profile bleibt nach Schema-Migrate erreichbar", async () => {
  const db = await neueTestdatenbank();
  const conn = { query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) };
  await db.exec(
    `CREATE TABLE tenant (id TEXT PRIMARY KEY);
     CREATE TABLE profile (
       tenant_id TEXT NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
       email TEXT NOT NULL, data JSONB NOT NULL, PRIMARY KEY (tenant_id, email));
     ALTER TABLE profile ENABLE ROW LEVEL SECURITY;
     ALTER TABLE profile FORCE  ROW LEVEL SECURITY;
     CREATE POLICY tenant_isolation ON profile
       USING (tenant_id = current_setting('app.current_tenant', true))
       WITH CHECK (tenant_id = current_setting('app.current_tenant', true));`,
  );
  await db.query(`INSERT INTO tenant (id) VALUES ($1)`, [BOOTSTRAP_TENANT_ID]);
  await db.query(`INSERT INTO profile (tenant_id, email, data) VALUES ($1, 'alt@x', '{"unrestricted":true}')`, [
    BOOTSTRAP_TENANT_ID,
  ]);

  await applySchema(conn);

  const rows = (await db.query(`SELECT email, data FROM profile`)).rows;
  assert.equal(rows.length, 1, "Bestands-Profil bleibt nach Migrate erhalten (kein Datenverlust)");
  assert.equal(rows[0].email, "alt@x");
});
