import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgStore, oeffneFassadeAufPglite } from "../pg-helpers.js";
import {
  makeDefaultState,
  registerTenant,
  setTenantSubscription,
  tenantSubscription,
} from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const A = "tenant_a";
const SUB = "sub_voucher_b";

const { speicher: fassade, db } = await oeffneFassadeAufPglite();

async function neuGeoeffnet() {
  await fassade.drainFlushes();
  const abzug = await db.clone();
  const runner = {
    withClient: (fn) =>
      fn({ query: (text, werte) => abzug.query(text, werte), exec: (sql) => abzug.exec(sql) }),
  };
  const speicher = makePgStore(runner, { prepareSchema: async () => {} });
  await speicher.init();
  return { speicher, schliessen: () => abzug.close() };
}

test("selektiver Patch: numberSetupFeeExempt setzen; Folge-Patch (subscriptionId) laesst es unberuehrt", () => {
  const s = makeDefaultState();
  registerTenant(s, A);
  setTenantSubscription(s, A, { numberSetupFeeExempt: true });
  assert.equal(tenantSubscription(s, A).numberSetupFeeExempt, true, "Flag gesetzt");
  setTenantSubscription(s, A, { subscriptionId: SUB });
  const sub = tenantSubscription(s, A);
  assert.equal(sub.subscriptionId, SUB, "subscriptionId gesetzt");
  assert.equal(sub.numberSetupFeeExempt, true, "Flag vom Folge-Patch unberuehrt");
});

test("tenantSubscription: Tenant ohne geprueften Flag -> numberSetupFeeExempt === false (nie undefined)", () => {
  const s = makeDefaultState();
  assert.equal(tenantSubscription(s, BOOTSTRAP_TENANT_ID).numberSetupFeeExempt, false);
});

test("selektiver Patch: numberSetupFeeExempt=false explizit setzbar (Grenzfall, kein truthy-Skip)", () => {
  const s = makeDefaultState();
  registerTenant(s, A);
  setTenantSubscription(s, A, { numberSetupFeeExempt: true });
  setTenantSubscription(s, A, { numberSetupFeeExempt: false });
  assert.equal(tenantSubscription(s, A).numberSetupFeeExempt, false);
});

test("pg-Round-Trip: setTenantSubscription via Fassade persistiert -> tenantSubscription liest numberSetupFeeExempt", async (t) => {
  fassade.setTenantSubscription(BOOTSTRAP_TENANT_ID, {
    subscriptionId: SUB,
    planSlug: "starter",
    numberSetupFeeExempt: true,
  });
  const { speicher, schliessen } = await neuGeoeffnet();
  t.after(schliessen);
  assert.equal(speicher.tenantSubscription(BOOTSTRAP_TENANT_ID).numberSetupFeeExempt, true);
});
