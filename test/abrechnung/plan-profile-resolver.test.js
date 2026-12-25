import test from "node:test";
import assert from "node:assert/strict";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { PROFILE_SKIP, resolveTierForTenant } from "../../src/billing/plan-profile-resolver.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

async function speicherMitKunde(tenant, stripePlanSlug = null) {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, tenant, { stripeCustomerId: `cus_${tenant}`, stripePlanSlug });
  return store;
}

test("Erfolg: liefert das Tier-Profil, ohne zu schreiben", async () => {
  const store = await speicherMitKunde("t_a", "starter");
  const profilVorher = (await store.kunde("t_a")).profile;
  const r = await resolveTierForTenant({ store, tenant: "t_a" });
  assert.equal(r.skip, undefined);
  assert.deepEqual(r.tier, planProfileFor("starter"));
  assert.deepEqual((await store.kunde("t_a")).profile, profilVorher, "das Profil des Kunden bleibt unveraendert");
});

test("kein/unbekannter planSlug -> skip no_plan (nie planProfileFor(undefined))", async () => {
  const store = await speicherMitKunde("t_a");
  const r = await resolveTierForTenant({ store, tenant: "t_a" });
  assert.equal(r.skip, PROFILE_SKIP.NO_PLAN);
  assert.equal(r.tier, undefined);
});

test("PROFILE_SKIP kennt nur noch no_plan", () => {
  assert.equal(PROFILE_SKIP.NO_ACCOUNT, undefined, "NO_ACCOUNT ist Phase S entfernt");
  assert.equal(PROFILE_SKIP.NO_EMAIL, undefined, "NO_EMAIL ist Phase S entfernt");
});
