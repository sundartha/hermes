import { test } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { applySchema } from "../../src/db/migrate.js";

const APP_ROLE = "app_user";
const TENANT_A = "tenant_a";
const TENANT_B = "tenant_b";
const RLS_ERROR = /row-level security|policy/i;

async function setup() {
  const db = await neueTestdatenbank();
  const conn = { query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) };
  await applySchema(conn);

  await db.query(`INSERT INTO tenant (id) VALUES ($1) ON CONFLICT DO NOTHING`, [TENANT_A]);
  await db.query(`INSERT INTO tenant (id) VALUES ($1) ON CONFLICT DO NOTHING`, [TENANT_B]);

  await db.exec(
    `CREATE ROLE ${APP_ROLE} NOLOGIN NOBYPASSRLS;
     GRANT SELECT, INSERT, UPDATE, DELETE ON call, settings, transcript_segment,
       action_item, calendar_event, usage, profile, notification, number,
       number_assignment TO ${APP_ROLE};
     GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};`,
  );
  return { db, conn };
}

async function asAppRole(db, tenantId, fn) {
  await db.query(`SET ROLE ${APP_ROLE}`);
  if (tenantId !== null) {
    await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  }
  try {
    return await fn();
  } finally {
    await db.query(`RESET ROLE`);
  }
}

function insertCall(db, id, tenantId) {
  return db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     VALUES ($1, $2, 'tok', 'inbound', 'active', now()::text)`,
    [id, tenantId],
  );
}

const TABELLEN_MIT_TENANT_ISOLATION = [
  "action_item",
  "anruf_frist",
  "anruf_ki_kosten",
  "anruf_ki_offen",
  "anruf_kosten",
  "anruf_suche_kosten",
  "anruf_telnyx_kosten",
  "bestaetigung_fehlversuch",
  "calendar_event",
  "call",
  "call_cost_evidence",
  "kundenmail",
  "leitung_auflegen",
  "minutenpaket",
  "minutenpaket_rest",
  "notification",
  "number",
  "number_assignment",
  "profile",
  "provisioning_job",
  "settings",
  "transcript_segment",
  "usage",
  "usage_event",
  "zusammenfassung_uebersetzt",
];

test("AC1: alle tenant_isolation-Policies tragen ein explizites WITH CHECK", async () => {
  const { db } = await setup();
  const rows = (
    await db.query(
      `SELECT tablename, with_check FROM pg_policies WHERE policyname = 'tenant_isolation'`,
    )
  ).rows;
  assert.deepEqual(rows.map((r) => r.tablename).sort(), TABELLEN_MIT_TENANT_ISOLATION);
  const missing = rows.filter((r) => r.with_check === null).map((r) => r.tablename);
  assert.deepEqual(missing, [], `Policies ohne explizites WITH CHECK: ${missing.join(", ")}`);
});

test("WITH CHECK: INSERT mit korrekter tenant_id passiert RLS", async () => {
  const { db } = await setup();
  await asAppRole(db, TENANT_A, () => insertCall(db, "c_ok", TENANT_A));
  const count = (await db.query(`SELECT count(*)::int AS n FROM call WHERE id = 'c_ok'`)).rows[0].n;
  assert.equal(count, 1, "legitime Zeile wurde geschrieben");
});

test("WITH CHECK: INSERT mit fremder tenant_id wird von RLS blockiert", async () => {
  const { db } = await setup();
  await assert.rejects(
    () => asAppRole(db, TENANT_A, () => insertCall(db, "c_evil", TENANT_B)),
    RLS_ERROR,
  );
});

test("WITH CHECK: INSERT ohne GUC wird von RLS blockiert (fail-closed)", async () => {
  const { db } = await setup();
  await assert.rejects(
    () => asAppRole(db, null, () => insertCall(db, "c_noguc", TENANT_A)),
    RLS_ERROR,
  );
});

test("Ohne Kunden sieht die Datenbankrolle keinen Anruf, auch wenn einer in der Tabelle steht", async () => {
  const { db } = await setup();
  await insertCall(db, "c_ungelesen", TENANT_A);
  const zaehle = async () => (await db.query("SELECT count(*)::int AS anzahl FROM call")).rows;
  assert.deepEqual(await zaehle(), [{ anzahl: 1 }], "Vorbedingung: der Anruf steht in der Tabelle");
  assert.deepEqual(await asAppRole(db, null, zaehle), [{ anzahl: 0 }]);
});

test("WITH CHECK: UPDATE das tenant_id auf fremden Tenant setzt, wird blockiert", async () => {
  const { db } = await setup();
  await insertCall(db, "c_update", TENANT_A);
  await assert.rejects(
    () =>
      asAppRole(db, TENANT_A, () =>
        db.query(`UPDATE call SET tenant_id = $1 WHERE id = 'c_update'`, [TENANT_B]),
      ),
    RLS_ERROR,
  );
});

test("WITH CHECK: UPDATE eigener Zeile ohne tenant_id-Aenderung passiert RLS", async () => {
  const { db } = await setup();
  await insertCall(db, "c_update2", TENANT_A);
  await asAppRole(db, TENANT_A, () =>
    db.query(`UPDATE call SET status = 'completed' WHERE id = 'c_update2'`),
  );
  const status = (await db.query(`SELECT status FROM call WHERE id = 'c_update2'`)).rows[0].status;
  assert.equal(status, "completed", "legitimes Update wurde uebernommen");
});

test("Schema-Idempotenz: applySchema zweimal aufrufen wirft keinen Fehler", async () => {
  const db = await neueTestdatenbank();
  const conn = { query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) };
  await applySchema(conn);
  await applySchema(conn);
  assert.ok(true, "zweiter applySchema-Aufruf ohne Fehler");
});
