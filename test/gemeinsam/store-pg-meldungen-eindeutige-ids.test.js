import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const FESTER_ZUFALL = 0.123456789;
const FESTE_UHRZEIT_MS = 1_700_000_000_000;
const ANZAHL_MELDUNGEN = 55;
const ERWARTET_BEHALTEN = 50;

async function mitAnruf() {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  return { store, db, callId: call.id };
}

const meldungenNeuesteZuerst = async (db) =>
  (await db.query(`SELECT id, title FROM notification WHERE tenant_id = $1 ORDER BY seq DESC`, [BOOTSTRAP_TENANT_ID])).rows;

async function letzteNotificationId(db) {
  const [neueste] = await meldungenNeuesteZuerst(db);
  return neueste?.id;
}

async function meldungenInGleicherMillisekunde(t, { store, db, callId }, uhrzeit) {
  t.mock.method(Math, "random", () => FESTER_ZUFALL);
  t.mock.method(Date, "now", () => uhrzeit);
  const vergebeneIds = new Set();
  for (let i = 0; i < ANZAHL_MELDUNGEN; i++) {
    await store.addNotification(`t${i}`, `b${i}`, callId);
    const id = await letzteNotificationId(db);
    assert.ok(id, `Meldung ${i}: newId lieferte eine leere ID`);
    assert.ok(!vergebeneIds.has(id), `Meldung ${i}: ID "${id}" wurde schon vergeben`);
    vergebeneIds.add(id);
  }
  t.mock.restoreAll();
}

test("55 Meldungen in derselben Millisekunde mit gleichem Zufall bleiben in der Datenbank 50, neueste zuerst", async (t) => {
  const welt = await mitAnruf();
  await meldungenInGleicherMillisekunde(t, welt, FESTE_UHRZEIT_MS);
  const meldungen = await meldungenNeuesteZuerst(welt.db);
  assert.equal(meldungen.length, ERWARTET_BEHALTEN);
  assert.equal(meldungen[0].title, "t54");
  assert.equal(new Set(meldungen.map((m) => m.id)).size, ERWARTET_BEHALTEN);
});
