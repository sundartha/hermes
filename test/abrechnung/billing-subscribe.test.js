import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createTenantSubscription,
  priceIdForPlan,
  hasActiveSubscription,
  checkoutSessionIdempotencyKey,
} from "../../src/billing/subscribe.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { config as realConfig } from "../../src/config.ts";
import { makeConfigOverrides } from "../helpers.js";

const TENANT = "t_x";
const CONFIG = withConfigNamespaces({
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
});

function fakeStore({ card = true, sub = null, pm = "pm_x" } = {}) {
  const state = {
    stripe: card
      ? { customerId: "cus_x", paymentMethodId: pm }
      : { customerId: null, paymentMethodId: null },
    subscription: { subscriptionId: sub, planSlug: null, currentPeriodEnd: null },
    kycLevel: null,
  };
  return {
    state,
    tenantStripe: () => state.stripe,
    tenantSubscription: () => state.subscription,
    setTenantStripe: (_t, patch) => Object.assign(state.stripe, patch),
    setTenantSubscription: (_t, patch) => {
      Object.assign(state.subscription, patch);
      return state.subscription;
    },
    setKycLevel: (_t, level) => {
      state.kycLevel = level;
    },
    setProfile: () => ({ changed: ["maxNumbers"] }),
    clearSuspendedAt: () => {},
    billingHoldActive: () => null,
    stampBudgetPeriod: () => false,
    ensureTenant: async () => {},
    clearBillingHold: () => {},
  };
}

function fakeBilling(spy = {}) {
  return {
    createSubscription: async (params) => {
      spy.params = params;
      return { subscriptionId: "sub_new", currentPeriodEnd: 1893456000, currentPeriodStart: 1890864000 };
    },
  };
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

test("createTenantSubscription: unbekannter Plan -> unknown_plan, kein Stripe-Call", async () => {
  const spy = {};
  const r = await createTenantSubscription({
    store: fakeStore(), billing: fakeBilling(spy), config: CONFIG, tenant: TENANT, planSlug: "gold",
  });
  assert.deepEqual(r, { ok: false, fehler: "unknown_plan" });
  assert.equal(spy.params, undefined, "kein createSubscription bei unbekanntem Plan");
});

test("createTenantSubscription: konfigurierter Tier ohne Price -> plan_unconfigured", async () => {
  const r = await createTenantSubscription({
    store: fakeStore(), billing: fakeBilling(), config: withConfigNamespaces({}), tenant: TENANT, planSlug: "starter",
  });
  assert.deepEqual(r, { ok: false, fehler: "plan_unconfigured" });
});

test("createTenantSubscription: ohne Karte -> no_card, kein Stripe-Call", async () => {
  const spy = {};
  const r = await createTenantSubscription({
    store: fakeStore({ card: false }), billing: fakeBilling(spy), config: CONFIG, tenant: TENANT, planSlug: "starter",
  });
  assert.deepEqual(r, { ok: false, fehler: "no_card" });
  assert.equal(spy.params, undefined, "kein createSubscription ohne Karte");
});

test("createTenantSubscription: bereits abonniert -> already_subscribed (Doppelabbuchungs-Schutz)", async () => {
  const spy = {};
  const r = await createTenantSubscription({
    store: fakeStore({ sub: "sub_old" }), billing: fakeBilling(spy), config: CONFIG, tenant: TENANT, planSlug: "starter",
  });
  assert.deepEqual(r, { ok: false, fehler: "already_subscribed" });
  assert.equal(spy.params, undefined, "kein zweites Abo");
});

test("createTenantSubscription: Happy-Pfad legt das Abo an und reicht den Idempotency-Key durch, die Kopie schreibt nur der Abgleich", async () => {
  const spy = {};
  const store = fakeStore();
  const r = await createTenantSubscription({
    store, billing: fakeBilling(spy), config: CONFIG, tenant: TENANT, planSlug: "business",
  });
  assert.equal(r.ok, true);
  assert.equal(r.wert.planSlug, "business");
  assert.equal(r.wert.subscriptionId, "sub_new");
  assert.equal(r.wert.currentPeriodEnd, 1893456000);
  assert.equal(spy.params.priceId, "price_business");
  assert.equal(spy.params.customerId, "cus_x");
  assert.equal(spy.params.paymentMethodId, "pm_x");
  assert.equal(spy.params.idempotencyKey, "sub_t_x_business_pm_x");
  assert.deepEqual(
    store.state.subscription,
    { subscriptionId: null, planSlug: null, currentPeriodEnd: null },
    "das Anlegen schreibt die Kopie nicht, sie entsteht allein aus dem Abgleich",
  );
});

test("createTenantSubscription: andere Karte -> anderer Idempotenz-Key (kein Param-Konflikt nach Karten-Neuwahl), gleiche Karte dedupt", async () => {
  const a = {}, b = {}, again = {};
  const runWith = (pm, spy) =>
    createTenantSubscription({
      store: fakeStore({ pm }), billing: fakeBilling(spy), config: CONFIG, tenant: TENANT, planSlug: "starter",
    });
  await runWith("pm_first", a);
  await runWith("pm_second", b);
  await runWith("pm_first", again);
  assert.notEqual(a.params.idempotencyKey, b.params.idempotencyKey, "neue Karte -> neuer Key");
  assert.equal(a.params.idempotencyKey, again.params.idempotencyKey, "gleiche Karte -> selber Key (Doppelklick dedupt)");
  assert.ok(a.params.idempotencyKey.startsWith("sub_t_x_starter_"), "Tenant+Plan bleiben stabil im Key");
  assert.ok(a.params.idempotencyKey.endsWith("pm_first"), "nur das PM-Suffix, nie ein anderer Wert");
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

test("hasActiveSubscription: gemeinsames Praedikat spiegelt store.tenantSubscription(tenant).subscriptionId", () => {
  assert.equal(hasActiveSubscription(fakeStore(), TENANT), false, "kein Abo -> false");
  assert.equal(hasActiveSubscription(fakeStore({ sub: "sub_old" }), TENANT), true, "Abo vorhanden -> true");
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
