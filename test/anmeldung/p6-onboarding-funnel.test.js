import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

test("Owner/Bootstrap bleibt nach migrate active (kein Lockout)", async () => {
  const { db } = await makePgTestStore();
  const r = await db.query(`SELECT status FROM tenant WHERE id=$1`, [BOOTSTRAP_TENANT_ID]);
  assert.equal(r.rows[0].status, "active");
});
