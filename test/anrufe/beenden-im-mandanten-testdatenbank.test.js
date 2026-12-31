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

async function laufenderAnrufVonB() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const [besitzer, pruefer] = [await neueInstanz(db), await neueInstanz(db)];
  const { id } = await legeAn(besitzer, "t_ende_b");
  return { besitzer, pruefer, id };
}

test("Ein laufender Anruf wird nur bei seinem eigenen Kunden gefunden", async () => {
  const { pruefer, id } = await laufenderAnrufVonB();

  assert.equal(await pruefer.attachActiveCall(id, { mandant: "t_ende_a" }), null, "beim fremden Kunden");
  const gefunden = await pruefer.attachActiveCall(id, { mandant: "t_ende_b" });
  assert.equal(gefunden?.id, id, "beim eigenen Kunden");
});

test("Ein beendeter Anruf wird auch bei seinem eigenen Kunden nicht mehr als laufend gefunden", async () => {
  const { pruefer, id } = await laufenderAnrufVonB();
  await pruefer.setCallEndedAt(id, "completed", ENDE_ZEIT);

  assert.equal(await pruefer.attachActiveCall(id, { mandant: "t_ende_b" }), null);
});

test("Hat ein anderer Prozess den Anruf beendet, bewacht ihn die erste Instanz nach dem nächsten Nachsehen nicht mehr", async () => {
  const { besitzer, pruefer, id } = await laufenderAnrufVonB();
  assert.equal(besitzer.anrufHierBewacht(id), true, "Vorbedingung: die erste Instanz bewacht den Anruf");
  await pruefer.setCallEndedAt(id, "completed", ENDE_ZEIT);

  await besitzer.attachActiveCall(id, { mandant: "t_ende_b" });

  assert.equal(besitzer.anrufHierBewacht(id), false);
});
