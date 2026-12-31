import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { makePgTestStore } from "../pg-helpers.js";

const E164 = "+15005550006";

async function nachBootstrap(tenantId, { laeufe = 1 } = {}) {
  const { store, db } = await makePgTestStore();
  for (let lauf = 0; lauf < laeufe; lauf += 1) await store.bootstrapTenant(E164, tenantId, PROVIDER.TELNYX);
  const mandanten = await db.query("SELECT status, kyc_level FROM tenant WHERE id = $1", [tenantId]);
  const nummern = await db.query("SELECT tenant_id, status, provider FROM number WHERE e164 = $1", [E164]);
  return {
    store,
    mandanten: mandanten.rows,
    nummern: nummern.rows,
  };
}

test("bootstrapTenant: legt den Bootstrap-Tenant (active) an + aktive Nummer", async () => {
  const { mandanten, nummern } = await nachBootstrap(BOOTSTRAP_TENANT_ID);
  assert.deepEqual(mandanten.map(({ status }) => status), ["active"]);
  assert.deepEqual(nummern, [{ tenant_id: BOOTSTRAP_TENANT_ID, status: "active", provider: PROVIDER.TELNYX }]);
});

test("bootstrapTenant: idempotent (zweiter Lauf, gleiche e164) - genau 1 Tenant/Nummer", async () => {
  const { mandanten, nummern } = await nachBootstrap(BOOTSTRAP_TENANT_ID, { laeufe: 2 });
  assert.equal(mandanten.length, 1);
  assert.equal(nummern.length, 1);
});

test("bootstrapTenant(owner): Owner hat danach kyc_level=id_verified", async () => {
  const { store, mandanten } = await nachBootstrap(BOOTSTRAP_TENANT_ID);
  assert.deepEqual(mandanten.map((zeile) => zeile.kyc_level), [KYC_LEVEL.ID_VERIFIED]);
  assert.equal(await store.kycReached(BOOTSTRAP_TENANT_ID, KYC_LEVEL.ID_VERIFIED), true);
});

test("bootstrapTenant(fremd): Nicht-Owner-tenantId bleibt UNGESEEDET (KYC-Gate sperrt fail-closed)", async () => {
  const { store, mandanten, nummern } = await nachBootstrap("user_fremd");
  assert.deepEqual(mandanten, [{ status: "active", kyc_level: null }]);
  assert.equal(nummern[0].tenant_id, "user_fremd", "aktive Nummer eingetragen");
  assert.equal(await store.kycReached("user_fremd", KYC_LEVEL.CARD), false, "kyc_level NICHT geseedet -> fail-closed");
});
