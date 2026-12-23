import { test } from "node:test";
import assert from "node:assert/strict";
import {
  priceIdForPlan,
  hasActiveSubscription,
} from "../../src/billing/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { config as realConfig } from "../../src/config.ts";
import { makeConfigOverrides } from "../helpers.js";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";

const TENANT = "t_x";
const CONFIG = withConfigNamespaces({
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
});

function fakeStore({ sub = null } = {}) {
  return mitAboGelesen({ tenantSubscription: () => ({ subscriptionId: sub, planSlug: null, currentPeriodEnd: null }) });
}

test("priceIdForPlan: bekannte Slugs -> Price, unbekannt/unkonfiguriert -> null", () => {
  assert.equal(priceIdForPlan("starter", CONFIG), "price_starter");
  assert.equal(priceIdForPlan("business", CONFIG), "price_business");
  assert.equal(priceIdForPlan("enterprise", CONFIG), null, "unbekannter Slug -> null");
  assert.equal(priceIdForPlan("starter", withConfigNamespaces({})), null, "fehlende Price-Id -> null");
});

test("priceIdForPlan: liest config.billing[key] vom ECHTEN config-Singleton (kein Bracket-Blindflug)", () => {
  const { withConfigOverrides } = makeConfigOverrides(realConfig);
  withConfigOverrides(
    { stripeStarterPriceId: "price_real_starter", stripeBusinessPriceId: "price_real_business" },
    () => {
      assert.equal(priceIdForPlan("starter", realConfig), "price_real_starter");
      assert.equal(priceIdForPlan("business", realConfig), "price_real_business");
    },
  );
});

test("hasActiveSubscription: gemeinsames Praedikat spiegelt die Abo-Kennung aus dem gelesenen Abo", async () => {
  assert.equal(await hasActiveSubscription(fakeStore(), TENANT), false, "kein Abo -> false");
  assert.equal(await hasActiveSubscription(fakeStore({ sub: "sub_old" }), TENANT), true, "Abo vorhanden -> true");
});
