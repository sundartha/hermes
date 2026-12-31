import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, makePgTestStore } from "../pg-helpers.js";

test("ERÖFFNUNG-1: ein abgebrochener Anruf, den niemand angenommen hat, steht als abgebrochen mit Ende und ohne Annahme in der Datenbank", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({
    direction: "outbound",
    from: "+4930555000310",
    to: "+4915112349944",
    goal: "Test",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
  });
  await store.persistCall(call.id);

  await store.endCallRecord(call.id, "cancelled");

  const { rows } = await db.query("SELECT status, answered_at IS NOT NULL AS angenommen, ended_at IS NOT NULL AS beendet FROM call WHERE id = $1", [call.id]);
  assert.deepEqual(rows, [{ status: "cancelled", angenommen: false, beendet: true }]);
});
