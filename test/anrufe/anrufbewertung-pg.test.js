import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const BEWERTUNG = { objectiveAchieved: true, result: { outcome: "Termin vereinbart.", commitments: ["Termin bestaetigt"] } };

test("AB-P1: die Anrufbewertung steht im Rueckgabewert und danach in der Tabelle call", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+4930555000413", to: "+4915112349413", goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  await store.persistCall(call.id);
  const zurueck = await store.recordCallAssessment(call.id, BEWERTUNG);
  assert.equal(zurueck.id, call.id);
  assert.equal(zurueck.objectiveAchieved, true);
  assert.deepEqual(zurueck.result, BEWERTUNG.result);
  await store.drainFlushes();
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
  const { rows } = await db.query("SELECT objective_achieved, result FROM call WHERE id = $1", [call.id]);
  assert.equal(rows[0].objective_achieved, "true");
  assert.deepEqual(rows[0].result, BEWERTUNG.result);
});

test("AB-P2: eine unbekannte Anrufkennung liefert null und loest kein Speichern aus", async () => {
  const { store, runner, db } = await makePgTestStore();
  await store.drainFlushes();
  let zugriffe = 0;
  const original = runner.withClient;
  runner.withClient = (arbeit) => {
    zugriffe += 1;
    return original(arbeit);
  };
  assert.equal(await store.recordCallAssessment("call_gibt_es_nicht", BEWERTUNG), null);
  await store.drainFlushes();
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM call WHERE id = $1", ["call_gibt_es_nicht"]);
  assert.equal(rows[0].anzahl, 0);
  zugriffe = 0;
  const call = store.createCall({ direction: "outbound", from: "+4930555000414", to: "+4915112349414", goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.recordCallAssessment(call.id, BEWERTUNG);
  await store.drainFlushes();
  assert.ok(zugriffe > 0);
});
