import assert from "node:assert/strict";
import { test } from "node:test";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const MANDANT = "t_5434_json";
const ENDE_MS = Date.parse("2026-11-19T12:00:00.000Z");
const iso = (minuten) => new Date(ENDE_MS - minuten * 60 * 1000).toISOString();

const { speicher: store, db } = await oeffneFassadeAufPglite();
await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [MANDANT]);

const neu = async (endedAt) => {
  const call = store.createCall({ direction: "outbound", from: "+4930555000436", to: "+4915112345435", goal: "Test", tenantId: MANDANT, provider: "telnyx" });
  if (endedAt) call.endedAt = endedAt;
  await store.persistCall(call.id);
  return call;
};

test("5434-J1: Im Postgres-Speicher filtert anrufeDesMandanten mit seit nach endedAt, ohne seit liefert es alle", async () => {
  const alt = await neu(iso(61));
  const grenze = await neu(iso(60));
  const offen = await neu();
  assert.deepEqual((await store.anrufeDesMandanten(MANDANT, iso(60))).map((call) => call.id), [grenze.id]);
  assert.deepEqual((await store.anrufeDesMandanten(MANDANT)).map((call) => call.id).toSorted(), [alt.id, grenze.id, offen.id].toSorted());
});
