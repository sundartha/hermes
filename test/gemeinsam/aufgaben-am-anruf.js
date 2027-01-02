import assert from "node:assert/strict";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

export async function aufgabenAmAnruf(store, callId, tenantId = BOOTSTRAP_TENANT_ID) {
  const { actionItems } = await store.anrufeFuerAnsicht(tenantId);
  return actionItems.filter((aufgabe) => aufgabe.callId === callId);
}

export async function setzeAufgabeErledigt(db, aufgabeId, tenantId = BOOTSTRAP_TENANT_ID) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
  const { rows } = await db.query("UPDATE action_item SET done = true WHERE id = $1 RETURNING id", [aufgabeId]);
  await db.query("COMMIT");
  assert.deepEqual(rows, [{ id: aufgabeId }], "Testaufbau: genau diese Aufgabe ist erledigt");
}
