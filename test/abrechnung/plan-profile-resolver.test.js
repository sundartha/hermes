import test from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  registerTenant,
  setTenantSubscription,
  tenantSubscription,
} from "../../src/store/state-ops.js";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { PROFILE_SKIP, resolveTierForTenant } from "../../src/billing/plan-profile-resolver.ts";

function storeOn(s) {
  return { tenantSubscription: (t) => tenantSubscription(s, t) };
}

test("Erfolg: liefert das Tier-Profil, ohne zu schreiben", async () => {
  const s = makeDefaultState();
  registerTenant(s, "t_a", {});
  setTenantSubscription(s, "t_a", { planSlug: "starter" });
  const r = await resolveTierForTenant({ store: storeOn(s), tenant: "t_a" });
  assert.equal(r.skip, undefined);
  assert.deepEqual(r.tier, planProfileFor("starter"));
  assert.equal(Object.keys(s.profiles).length, 0);
});

test("kein/unbekannter planSlug -> skip no_plan (nie planProfileFor(undefined))", async () => {
  const s = makeDefaultState();
  registerTenant(s, "t_a", {});
  const r = await resolveTierForTenant({ store: storeOn(s), tenant: "t_a" });
  assert.equal(r.skip, PROFILE_SKIP.NO_PLAN);
  assert.equal(r.tier, undefined);
});

test("PROFILE_SKIP kennt nur noch no_plan", () => {
  assert.equal(PROFILE_SKIP.NO_ACCOUNT, undefined, "NO_ACCOUNT ist Phase S entfernt");
  assert.equal(PROFILE_SKIP.NO_EMAIL, undefined, "NO_EMAIL ist Phase S entfernt");
});
