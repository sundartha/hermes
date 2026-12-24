import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { legeNummernAn, makePgTestStore } from "../pg-helpers.js";

async function reopen(db) {
  const store = makePgStore({
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  });
  await store.init();
  return store;
}

test("pg-Roundtrip erhaelt createdAt exakt (Datenbank -> Neuoeffnen -> Lesen, TIMESTAMPTZ -> ISO)", async () => {
  const { db } = await makePgTestStore();
  const job = {
    id: "job_x", numberId: "num_x", tenantId: BOOTSTRAP_TENANT_ID, kind: "provision_number",
    status: "queued", idempotencyKey: "provision_num_x", attempts: 0, lastError: null,
    createdAt: "2026-03-04T05:06:07.089Z",
  };
  await legeNummernAn(db, {
    numbers: [{ id: "num_x", e164: null, tenantId: BOOTSTRAP_TENANT_ID, provider: PROVIDER.TELNYX, status: "provisioning", providerNumberId: null }],
    provisioningJobs: [job],
  });
  const created = job.createdAt;
  const { provisioningJobs } = await (await reopen(db)).nummernbildVon(BOOTSTRAP_TENANT_ID);
  const persisted = provisioningJobs.find((j) => j.id === job.id);
  assert.ok(persisted, "Job ueberlebt Re-Hydrierung");
  assert.equal(persisted.createdAt, created, "createdAt exakt erhalten");
});
