import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const TENANT_A = "tenant_a";
const TENANT_B = "tenant_b";
const KUNDE_MIT_VERBRAUCH = "kunde_mit_verbrauch";
const KUNDE_OHNE_VERBRAUCH = "kunde_ohne_verbrauch";
const ANRUFENDER_KUNDE = "anrufender_kunde";
const ANDERER_ANRUFENDER_KUNDE = "anderer_anrufender_kunde";
const APP_ROLE = "app_user";

const { store: speicher, db } = await makePgTestStore();
for (const tenantId of [TENANT_A, TENANT_B]) {
  await db.query("INSERT INTO tenant (id) VALUES ($1)", [tenantId]);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  await db.query("INSERT INTO usage (tenant_id, input_tokens, output_tokens, cost_eur, calls) VALUES ($1, 100, 200, 3.5, 4)", [tenantId]);
  await db.query(
    `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
     VALUES ($1, $2, NULL, 'number_month', 1, 500, '2026-01-01T00:00:00.000Z')`,
    [`ue_${tenantId}`, tenantId],
  );
}
await db.query("RESET app.current_tenant");
await db.exec(`CREATE ROLE ${APP_ROLE} NOLOGIN; GRANT SELECT ON usage, usage_event TO ${APP_ROLE};`);

test("P4 Test 2: trackUsage(A) beeinflusst B nicht (frischer Null-Bucket)", async () => {
  await legeMandantAn(speicher, KUNDE_MIT_VERBRAUCH);
  await legeMandantAn(speicher, KUNDE_OHNE_VERBRAUCH);
  await speicher.trackUsage(KUNDE_MIT_VERBRAUCH, tokensOf(1_000_000, 1_000_000), PRICES);
  assert.equal((await speicher.usageOf(KUNDE_MIT_VERBRAUCH)).inputTokens, 1_000_000, "A ist gebucht");
  const bucketB = await speicher.usageOf(KUNDE_OHNE_VERBRAUCH);
  assert.deepEqual(bucketB, {
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    costMicroCentsRem: 0,
    ttsCharacters: 0,
    calls: 0,
    spendMonthKey: null,
    spendMonthCostCents: 0,
  });
});

async function ausgehendAngelegt(store, { tenantId, to, requestedBy }) {
  const call = store.createCall({ direction: "outbound", from: "+49", to, tenantId, requestedBy });
  await store.persistCall(call.id);
}

test("Anrufe eines anderen Kunden zählen nicht mit, auch nicht beim selben Auftraggeber", async () => {
  await legeMandantAn(speicher, ANRUFENDER_KUNDE);
  await legeMandantAn(speicher, ANDERER_ANRUFENDER_KUNDE);
  const vorEinerStunde = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await ausgehendAngelegt(speicher, { tenantId: ANRUFENDER_KUNDE, to: "+49", requestedBy: "x@a" });
  await ausgehendAngelegt(speicher, { tenantId: ANRUFENDER_KUNDE, to: "+49", requestedBy: "y@a" });
  await ausgehendAngelegt(speicher, { tenantId: ANDERER_ANRUFENDER_KUNDE, to: "+49", requestedBy: "x@a" });

  assert.equal(await speicher.countOutboundCallsSince(vorEinerStunde, { tenantId: ANRUFENDER_KUNDE }), 2);
  assert.equal(await speicher.countOutboundCallsSince(vorEinerStunde, { tenantId: ANDERER_ANRUFENDER_KUNDE }), 1);
  assert.equal(await speicher.countOutboundCallsSince(vorEinerStunde, { tenantId: ANRUFENDER_KUNDE, requestedBy: "x@a" }), 1);
});

async function sichtbareKunden(tabelle, kunde) {
  await db.query(`SET ROLE ${APP_ROLE}`);
  try {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);
    return (await db.query(`SELECT tenant_id FROM ${tabelle} ORDER BY tenant_id`)).rows.map((zeile) => zeile.tenant_id);
  } finally {
    await db.query("RESET ROLE");
  }
}

test("P4 Test 5: Ein Kunde sieht in der Verbrauchstabelle nur seine eigene Zeile", async () => {
  assert.deepEqual(await sichtbareKunden("usage", BOOTSTRAP_TENANT_ID), [BOOTSTRAP_TENANT_ID]);
});

test("P6b3 Test 7: Ein Kunde sieht nur seine eigenen gebuchten Nutzungsereignisse", async () => {
  assert.deepEqual(await sichtbareKunden("usage_event", TENANT_A), [TENANT_A]);
});
