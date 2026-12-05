import assert from "node:assert/strict";
import { test } from "node:test";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const MANDANT = "t_h7c2b4b3_json";
const ANDERER = "t_h7c2b4b3_json_anderer";
const KONVERSATION = "conv_h7c2b4b3_json";

const { speicher: store, db } = await oeffneFassadeAufPglite();
for (const id of [MANDANT, ANDERER, "t_h7c2b4b3_json_j2", "t_h7c2b4b3_json_j2_fremd"]) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [id]);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [id]);
}

const neu = async (tenantId) => {
  const call = store.createCall({ direction: "outbound", from: "+4930555000431", to: "+4915112349944", goal: "Test", tenantId, provider: "telnyx" });
  await store.persistCall(call.id);
  return call;
};

test("H7c2b4b3-J1: Im Postgres-Speicher findet anderesAnrufMitKonversation nur andere Anrufe mit der Kennung", async () => {
  const eigen = await neu(MANDANT);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  await db.query(`UPDATE call SET elevenlabs_conversation_id = $1 WHERE id = $2`, [KONVERSATION, eigen.id]);
  assert.equal(await store.anderesAnrufMitKonversation(eigen.id, KONVERSATION), false);
  const andere = await neu(ANDERER);
  assert.equal(await store.anderesAnrufMitKonversation(andere.id, KONVERSATION), true);
  assert.equal(await store.anderesAnrufMitKonversation(andere.id, "conv_unbekannt"), false);
});

test("H7c2b4b3-J2: Im Postgres-Speicher liefert anrufeDesMandanten nur die Anrufe dieses Mandanten", async () => {
  const eigener = await neu("t_h7c2b4b3_json_j2");
  const fremder = await neu("t_h7c2b4b3_json_j2_fremd");
  assert.deepEqual((await store.anrufeDesMandanten("t_h7c2b4b3_json_j2")).map((call) => call.id), [eigener.id]);
  assert.deepEqual((await store.anrufeDesMandanten("t_h7c2b4b3_json_j2_fremd")).map((call) => call.id), [fremder.id]);
});
