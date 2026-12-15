import { test } from "node:test";
import assert from "node:assert/strict";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const NUMMER = "+4915799990771";
const GEGENSTELLE = "+4915112349971";
const MANDANT = "t_h7b_json";

const { speicher: store, db } = await oeffneFassadeAufPglite();
await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [MANDANT]);

async function neuerAnruf(angaben) {
  const call = store.createCall({ goal: "Test", tenantId: MANDANT, provider: "telnyx", ...angaben });
  await store.persistCall(call.id);
  return call;
}

test("H7b-J1: im Postgres-Speicher sperrt ein aktiver Anruf die Nummer, jede andere bleibt frei", async () => {
  await neuerAnruf({ direction: "outbound", from: NUMMER, to: GEGENSTELLE });
  assert.equal(await store.numberHasActiveCall(NUMMER), true);
  assert.equal(await store.numberHasActiveCall("+4915799990772"), false);
});

test("6579: im Postgres-Speicher sperrt ein laufender eingehender Anruf die Zielnummer, ein beendeter sperrt keine", async () => {
  const angerufen = "+4915799990773";
  const frei = "+4915799990774";
  await neuerAnruf({ direction: "inbound", from: GEGENSTELLE, to: angerufen });
  const beendet = await neuerAnruf({ direction: "outbound", from: frei, to: GEGENSTELLE });
  await store.endCallRecord(beendet.id, "completed");
  assert.equal(await store.numberHasActiveCall(angerufen), true);
  assert.equal(await store.numberHasActiveCall(frei), false);
});
