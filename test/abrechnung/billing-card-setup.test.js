import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { neueCheckoutSitzung } from "../../src/billing/eingang.ts";
import { CustomerMissingError } from "../../src/billing/errors.ts";
import { mitStripeKundeFallsLeer } from "../helpers/abo-gelesen-attrappe.js";

const TENANT = "t_x";

function fakeStore({ customerId = null, paymentMethodId = null, paymentMethodType = null } = {}) {
  const state = { stripe: { customerId, paymentMethodId, paymentMethodType } };
  return mitStripeKundeFallsLeer({
    state,
    tenantStripe: () => state.stripe,
    setTenantStripe: (_t, patch) => Object.assign(state.stripe, patch),
  });
}

function ohneOffeneSitzungen(billing) {
  return {
    listOpenCheckoutSessions: async () => [],
    expireCheckoutSession: async () => assert.fail("ohne offene Sitzung wird nichts ungueltig gemacht"),
    ...billing,
  };
}

function oeffne({ store, billing, retryDelayMs = 0 }, legeAn) {
  return neueCheckoutSitzung({ store, billing: ohneOffeneSitzungen(billing), tenant: TENANT, retryDelayMs }, legeAn);
}

async function ohneZeitablauf(laufend) {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const ausgang = laufend.then(
      (wert) => ({ wert }),
      (fehler) => ({ fehler }),
    );
    let fertig = null;
    ausgang.then((a) => (fertig = a));
    for (let i = 0; i < 50 && !fertig; i += 1) await Promise.resolve();
    assert.ok(fertig, "der Checkout endet, ohne dass Zeit vergeht (kein Warten)");
    if ("fehler" in fertig) throw fertig.fehler;
    return fertig.wert;
  } finally {
    mock.timers.reset();
  }
}

test("Checkout: existierender Customer wird wiederverwendet, kein zweiter Stripe-Call", async () => {
  const store = fakeStore({ customerId: "cus_x" });
  const billing = { createCustomer: async () => assert.fail("kein zweiter createCustomer-Call erwartet") };
  const checkoutKunden = [];
  await oeffne({ store, billing }, async (customerId) =>
    checkoutKunden.push(customerId),
  );
  assert.deepEqual(checkoutKunden, ["cus_x"]);
});

test("Checkout: kein Customer -> legt ihn an und persistiert", async () => {
  const store = fakeStore();
  const angelegt = [];
  const billing = {
    createCustomer: async ({ tenantRef }) => {
      angelegt.push(tenantRef);
      return { customerId: "cus_new" };
    },
  };
  const checkoutKunden = [];
  await oeffne({ store, billing }, async (customerId) =>
    checkoutKunden.push(customerId),
  );
  assert.deepEqual(angelegt, [TENANT], "genau ein Stripe-Customer für den Mandanten angelegt");
  assert.deepEqual(checkoutKunden, ["cus_new"]);
  assert.equal(store.state.stripe.customerId, "cus_new");
});

test("neueCheckoutSitzung: Happy-Path - Checkout gelingt sofort -> healed:false, kein createCustomer-Zusatzaufruf, kein Warten", async () => {
  const store = fakeStore({ customerId: "cus_x" });
  const billing = { createCustomer: async () => assert.fail("kein createCustomer erwartet") };
  const startCheckout = async (customerId) => ({ url: `https://stripe.test/${customerId}` });
  const result = await ohneZeitablauf(oeffne({ store, billing, retryDelayMs: 1500 }, startCheckout));
  assert.deepEqual(result, { session: { url: "https://stripe.test/cus_x" }, healed: false });
  assert.equal(store.state.stripe.customerId, "cus_x", "Store unveraendert");
});

test("neueCheckoutSitzung: gespeicherter Customer stale (CustomerMissingError) -> heilt, EIN Retry mit frischem Customer, PM mit geloescht, ", async () => {
  const store = fakeStore({
    customerId: "cus_stale",
    paymentMethodId: "pm_stale",
    paymentMethodType: "card",
  });
  const billing = { createCustomer: async () => ({ customerId: "cus_fresh" }) };
  const calls = [];
  const startCheckout = async (customerId) => {
    calls.push(customerId);
    if (customerId === "cus_stale")
      throw new CustomerMissingError("Stripe createSetupCheckoutSession fehlgeschlagen: HTTP 400 resource_missing");
    return { url: "https://stripe.test/ok" };
  };
  const result = await oeffne({ store, billing }, startCheckout);
  assert.deepEqual(result, { session: { url: "https://stripe.test/ok" }, healed: true });
  assert.deepEqual(calls, ["cus_stale", "cus_fresh"], "Retry mit dem frisch angelegten Customer");
  assert.equal(store.state.stripe.customerId, "cus_fresh");
  assert.equal(store.state.stripe.paymentMethodId, null, "tote paymentMethodId wird mitgeloescht (haengt am toten Customer)");
  assert.equal(
    store.state.stripe.paymentMethodType,
    null,
    "GP-P2: der Typ verschwindet mit - sonst bescheinigte er der naechsten Methode Eignung",
  );
});

test("neueCheckoutSitzung: auch ein FRISCH angelegter Customer kann CustomerMissing treffen (Nachtrag 3, Sichtbarkeits-Verzoegerung) -> heilt trotzdem, 2 createCustomer-Calls", async () => {
  const store = fakeStore();
  let customerCallCount = 0;
  const billing = {
    createCustomer: async () => {
      customerCallCount += 1;
      return { customerId: customerCallCount === 1 ? "cus_1" : "cus_2" };
    },
  };
  const calls = [];
  const startCheckout = async (customerId) => {
    calls.push(customerId);
    if (customerId === "cus_1")
      throw new CustomerMissingError("Stripe createSetupCheckoutSession fehlgeschlagen: HTTP 400 resource_missing");
    return { url: "https://stripe.test/ok" };
  };
  const result = await oeffne({ store, billing }, startCheckout);
  assert.equal(result.healed, true);
  assert.equal(customerCallCount, 2, "ensureCustomer legt zweimal an (initial + Heal)");
  assert.deepEqual(calls, ["cus_1", "cus_2"]);
});

test("neueCheckoutSitzung: zweiter Fehlschlag propagiert unveraendert (kein Loop)", async () => {
  const store = fakeStore({ customerId: "cus_stale" });
  const billing = { createCustomer: async () => ({ customerId: "cus_fresh" }) };
  let checkoutCallCount = 0;
  const startCheckout = async (customerId) => {
    checkoutCallCount += 1;
    throw new CustomerMissingError(`Stripe x fehlgeschlagen: HTTP 400 resource_missing (${customerId})`);
  };
  await assert.rejects(
    () =>
      oeffne({ store, billing }, startCheckout),
    CustomerMissingError,
  );
  assert.equal(checkoutCallCount, 2, "genau EIN Retry (kein Loop, kein dritter Versuch)");
});

test("neueCheckoutSitzung: fremder Fehler propagiert sofort, kein Heal-Versuch, Store unveraendert", async () => {
  const store = fakeStore({ customerId: "cus_x", paymentMethodId: "pm_x" });
  const billing = { createCustomer: async () => assert.fail("kein Heal bei fremdem Fehler erwartet") };
  const startCheckout = async () => {
    throw new Error("irgendein anderer Stripe-Fehler");
  };
  await assert.rejects(
    () =>
      ohneZeitablauf(oeffne({ store, billing, retryDelayMs: 1500 }, startCheckout)),
    /irgendein anderer Stripe-Fehler/,
  );
  assert.equal(store.state.stripe.customerId, "cus_x", "Store unveraendert");
  assert.equal(store.state.stripe.paymentMethodId, "pm_x");
});

test("neueCheckoutSitzung: retryDelayMs 0 -> Heal laeuft ohne Warten (T5-Grenzfall)", async () => {
  const store = fakeStore({ customerId: "cus_stale" });
  const billing = { createCustomer: async () => ({ customerId: "cus_fresh" }) };
  const startCheckout = async (customerId) => {
    if (customerId === "cus_stale")
      throw new CustomerMissingError("Stripe createSetupCheckoutSession fehlgeschlagen: HTTP 400 resource_missing");
    return { url: "ok" };
  };
  const result = await ohneZeitablauf(oeffne({ store, billing, retryDelayMs: 0 }, startCheckout));
  assert.equal(result.healed, true, "0 = sofortiger Retry ohne Warten");
});

test("neueCheckoutSitzung: der Retry wartet retryDelayMs ab, bevor der zweite Checkout startet", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const store = fakeStore({ customerId: "cus_stale" });
    const billing = { createCustomer: async () => ({ customerId: "cus_fresh" }) };
    const calls = [];
    const startCheckout = async (customerId) => {
      calls.push(customerId);
      if (customerId === "cus_stale") throw new CustomerMissingError("resource_missing");
      return { url: "https://stripe.test/ok" };
    };
    const laufend = oeffne({ store, billing, retryDelayMs: 1500 }, startCheckout);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    assert.deepEqual(calls, ["cus_stale"], "Retry wartet auf die Frist");
    mock.timers.tick(1500);
    const result = await laufend;
    assert.deepEqual(calls, ["cus_stale", "cus_fresh"]);
    assert.equal(result.healed, true);
  } finally {
    mock.timers.reset();
  }
});
