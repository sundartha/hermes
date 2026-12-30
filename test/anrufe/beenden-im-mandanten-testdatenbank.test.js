import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANTEN = ["t_ende_a", "t_ende_b"];
const ZIEL = "+4915112349944";
const ENDE_ZEIT = "2026-01-01T00:10:00.000Z";

async function neueInstanz(db) {
  const store = makePgStore({ withClient: (fn) => fn(db) });
  await store.init();
  return store;
}

async function mitMandanten(db) {
  await neueInstanz(db);
  for (const id of MANDANTEN) {
    await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [id]);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [id]);
  }
}

async function legeAn(store, tenantId) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000302", to: ZIEL, goal: "Test", tenantId });
  await store.persistCall(call.id);
  return call;
}

test("BEENDEN-2: ein laufender Anruf wird nur in seinem eigenen Mandanten gefunden, nach dem Ende auch dort nicht mehr", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const [besitzer, pruefer] = [await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(besitzer, "t_ende_b");
  assert.equal(await pruefer.attachActiveCall(call.id, { mandant: "t_ende_a" }), null);
  const gefunden = await pruefer.attachActiveCall(call.id, { mandant: "t_ende_b" });
  assert.equal(gefunden?.id, call.id);
  await pruefer.setCallEndedAt(call.id, "completed", ENDE_ZEIT);
  assert.equal(await pruefer.attachActiveCall(call.id, { mandant: "t_ende_b" }), null);
});

test("BEENDEN-3: hat ein anderer Prozess den Anruf beendet, zeigt der Spiegel des Besitzers Status, Endzeit und Grund der Datenbankzeile", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const [besitzer, pruefer] = [await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(besitzer, "t_ende_b");
  await pruefer.attachActiveCall(call.id, { mandant: "t_ende_b" });
  pruefer.recordFailureReason(call.id, "budget-exhausted");
  await pruefer.setCallEndedAt(call.id, "completed", ENDE_ZEIT);
  assert.equal(await besitzer.attachActiveCall(call.id, { mandant: "t_ende_b" }), null);
  const spiegel = await besitzer.leseCall(call.id);
  assert.equal(spiegel.status, "completed");
  assert.equal(spiegel.endedAt, ENDE_ZEIT);
  assert.equal(spiegel.failureReason, "budget-exhausted");
  assert.equal(besitzer.anrufHierBewacht(call.id), false);
});
