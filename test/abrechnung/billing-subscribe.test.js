import { test } from "node:test";
import assert from "node:assert/strict";
import {
  priceIdForPlan,
  hasActiveSubscription,
  checkoutSessionIdempotencyKey,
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

const idemKey = (tenant, planSlug, priceId, customerId = "cus_a") =>
  checkoutSessionIdempotencyKey({ tenant, planSlug, priceId, customerId });

test("checkoutSessionIdempotencyKey: deterministisch aus Tenant+Plan+Price+Customer (kein Zufall), unterscheidet Plaene/Prices/Tenants/Customer, KEIN PM-Suffix", () => {
  assert.equal(
    idemKey("t_x", "starter", "price_a"),
    idemKey("t_x", "starter", "price_a"),
    "gleicher Tenant+Plan+Price+Customer -> gleicher Key (Doppelklick/zwei Tabs bekommen dieselbe Session)",
  );
  assert.notEqual(
    idemKey("t_x", "starter", "price_a"),
    idemKey("t_x", "starter", "price_b"),
    "anderer Price (Preis-Update) -> anderer Key (kein idempotency_error/24h-Lockout)",
  );
  assert.notEqual(
    idemKey("t_x", "starter", "price_a"),
    idemKey("t_x", "business", "price_a"),
    "anderer Plan -> anderer Key",
  );
  assert.notEqual(
    idemKey("t_x", "starter", "price_a"),
    idemKey("t_y", "starter", "price_a"),
    "anderer Tenant -> anderer Key",
  );
  assert.notEqual(
    idemKey("t_x", "starter", "price_a", "cus_stale"),
    idemKey("t_x", "starter", "price_a", "cus_fresh"),
    "andere customerId (Heal-Retry) -> anderer Key",
  );
});

test("hasActiveSubscription: gemeinsames Praedikat spiegelt die Abo-Kennung aus dem gelesenen Abo", async () => {
  assert.equal(await hasActiveSubscription(fakeStore(), TENANT), false, "kein Abo -> false");
  assert.equal(await hasActiveSubscription(fakeStore({ sub: "sub_old" }), TENANT), true, "Abo vorhanden -> true");
});

test("checkoutSessionIdempotencyKey: Schluessel aus Mandant, Tarif, Preis und Kunde, ohne Zustimmungszeitpunkt", () => {
  const basis = { tenant: "t", planSlug: "starter", priceId: "p", customerId: "c" };
  assert.equal(checkoutSessionIdempotencyKey(basis), "subcs_t_starter_p_c");
  const at = "2026-12-01T10:00:00.000Z";
  assert.equal(
    checkoutSessionIdempotencyKey({ ...basis, widerrufBeginnAt: at }),
    "subcs_t_starter_p_c",
    "die Zustimmung holt Stripe auf der Bezahlseite ein, Hermes nimmt keinen Zeitpunkt in den Schluessel",
  );
});
