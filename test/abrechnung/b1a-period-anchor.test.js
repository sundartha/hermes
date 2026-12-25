import { test } from "node:test";
import assert from "node:assert/strict";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const A = "tenant_a";
const START = 1690000000;
const SUB = "sub_b1a";

test("selektiver Patch: currentPeriodStart setzen; Folge-Patch (subscriptionId) laesst den Start unberuehrt", async () => {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, A);
  await store.setTenantSubscription(A, { currentPeriodStart: START });
  assert.equal((await store.tenantSubscription(A)).currentPeriodStart, START, "Start gesetzt");
  await store.setTenantSubscription(A, { subscriptionId: SUB });
  const sub = await store.tenantSubscription(A);
  assert.equal(sub.subscriptionId, SUB, "subscriptionId gesetzt");
  assert.equal(sub.currentPeriodStart, START, "Start vom Folge-Patch unberuehrt");
});

test("tenantSubscription: Tenant ohne Anker -> currentPeriodStart === null (nie undefined)", async () => {
  const { store } = await makePgTestStore();
  assert.equal((await store.tenantSubscription(BOOTSTRAP_TENANT_ID)).currentPeriodStart, null);
});

test("pg-Round-Trip: setTenantSubscription via Fassade -> tenantSubscription liest currentPeriodStart", async () => {
  const { store } = await makePgTestStore();
  await store.setTenantSubscription(BOOTSTRAP_TENANT_ID, {
    subscriptionId: SUB,
    planSlug: "starter",
    currentPeriodEnd: 1893456000,
    currentPeriodStart: START,
  });
  assert.equal((await store.tenantSubscription(BOOTSTRAP_TENANT_ID)).currentPeriodStart, START);
});
