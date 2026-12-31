import test from "node:test";
import assert from "node:assert/strict";
import { PROFILE_SKIP, resolveTierForTenant } from "../../src/billing/plan-profile-resolver.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

test("kein/unbekannter planSlug -> skip no_plan (nie planProfileFor(undefined))", async () => {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, "t_a", { stripeCustomerId: "cus_t_a", stripePlanSlug: null });
  const r = await resolveTierForTenant({ store, tenant: "t_a" });
  assert.equal(r.skip, PROFILE_SKIP.NO_PLAN);
  assert.equal(r.tier, undefined);
});
