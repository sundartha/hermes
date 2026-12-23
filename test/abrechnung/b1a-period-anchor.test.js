import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import {
  makeDefaultState,
  registerTenant,
  setTenantSubscription,
  tenantSubscription,
} from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const A = "tenant_a";
const START = 1690000000;
const SUB = "sub_b1a";

test("selektiver Patch: currentPeriodStart setzen; Folge-Patch (subscriptionId) laesst den Start unberuehrt", () => {
  const s = makeDefaultState();
  registerTenant(s, A);
  setTenantSubscription(s, A, { currentPeriodStart: START });
  assert.equal(tenantSubscription(s, A).currentPeriodStart, START, "Start gesetzt");
  setTenantSubscription(s, A, { subscriptionId: SUB });
  const sub = tenantSubscription(s, A);
  assert.equal(sub.subscriptionId, SUB, "subscriptionId gesetzt");
  assert.equal(sub.currentPeriodStart, START, "Start vom Folge-Patch unberuehrt");
});

test("tenantSubscription: Tenant ohne Anker -> currentPeriodStart === null (nie undefined)", () => {
  const s = makeDefaultState();
  assert.equal(tenantSubscription(s, BOOTSTRAP_TENANT_ID).currentPeriodStart, null);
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
