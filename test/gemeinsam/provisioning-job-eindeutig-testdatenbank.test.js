import { test } from "node:test";
import assert from "node:assert/strict";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { legeMandantAn, legeNummernAn, makePgTestStore } = await import("../pg-helpers.js");
const { store, db } = await makePgTestStore();

const MANDANT_A = "t_job_a";
const MANDANT_B = "t_job_b";
const REGEL_NAME = "provisioning_job_tenant_idempotency_key";

await legeMandantAn(store, MANDANT_A);
await legeMandantAn(store, MANDANT_B);

const nummerAnlegen = (id, mandant) =>
  db.query(`INSERT INTO number (id, tenant_id) VALUES ($1, $2)`, [id, mandant]);

await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT_A]);
await nummerAnlegen("n_job_a", MANDANT_A);
await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT_B]);
await nummerAnlegen("n_job_b", MANDANT_B);

const jobAnlegen = async (id, mandant, schluessel) => {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [mandant]);
  return db.query(
    `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key)
     VALUES ($1, $2, $3, 'order', 'queued', $4)`,
    [id, mandant, mandant === MANDANT_A ? "n_job_a" : "n_job_b", schluessel],
  );
};

const zeilen = async (mandant, schluessel) => {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [mandant]);
  const { rows } = await db.query(
    "SELECT id, status FROM provisioning_job WHERE tenant_id = $1 AND idempotency_key = $2 ORDER BY id",
    [mandant, schluessel],
  );
  return rows;
};

test("Datenbank lehnt dieselbe Spur desselben Kunden ein zweites Mal ab, die erste bleibt", async () => {
  await jobAnlegen("j_eins", MANDANT_A, "order_n1");
  await assert.rejects(() => jobAnlegen("j_zwei", MANDANT_A, "order_n1"), new RegExp(REGEL_NAME));
  assert.deepEqual(await zeilen(MANDANT_A, "order_n1"), [{ id: "j_eins", status: "queued" }]);
});

test("Zwei Kunden duerfen denselben Schluessel je einmal haben", async () => {
  await jobAnlegen("j_a_gleich", MANDANT_A, "order_gleich");
  await jobAnlegen("j_b_gleich", MANDANT_B, "order_gleich");
  assert.deepEqual(await zeilen(MANDANT_A, "order_gleich"), [{ id: "j_a_gleich", status: "queued" }]);
  assert.deepEqual(await zeilen(MANDANT_B, "order_gleich"), [{ id: "j_b_gleich", status: "queued" }]);
});

test("Migration legt die Regel auf einer Tabelle mit Bestandszeilen an und laesst die Zeilen unveraendert", async () => {
  const { store: speicher, db: datenbank } = await makePgTestStore();
  await legeNummernAn(datenbank, {
    numbers: [{ id: "n_alt_a", tenantId: "t_alt_a" }, { id: "n_alt_b", tenantId: "t_alt_b" }],
    provisioningJobs: [
      { id: "j_alt_a", numberId: "n_alt_a", tenantId: "t_alt_a", kind: "order", status: "done", idempotencyKey: "order_alt" },
      { id: "j_alt_b", numberId: "n_alt_b", tenantId: "t_alt_b", kind: "order", status: "queued", idempotencyKey: "order_alt" },
    ],
  });
  await datenbank.query(`ALTER TABLE provisioning_job DROP CONSTRAINT ${REGEL_NAME}`);
  await datenbank.query("DELETE FROM schema_migrations WHERE name = '0029_provisioning_job_eindeutig'");

  await speicher.init();

  const { rows } = await datenbank.query("SELECT id, tenant_id, idempotency_key, status FROM provisioning_job ORDER BY id");
  assert.deepEqual(rows.map((zeile) => ({ ...zeile })), [
    { id: "j_alt_a", tenant_id: "t_alt_a", idempotency_key: "order_alt", status: "done" },
    { id: "j_alt_b", tenant_id: "t_alt_b", idempotency_key: "order_alt", status: "queued" },
  ]);
  await assert.rejects(
    () =>
      datenbank.query(
        `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key)
         VALUES ('j_doppelt', 't_alt_a', 'n_alt_a', 'order', 'queued', 'order_alt')`,
      ),
    new RegExp(REGEL_NAME),
  );
});
