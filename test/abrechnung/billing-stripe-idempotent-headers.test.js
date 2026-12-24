import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/eingang.ts";
import { makeStripeStub } from "../helpers.js";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";

const SECRET = "sk_test_idempotent-headers-probe";

const withStripeStub = makeStripeStub(config, SECRET);

const LESEN_FRIST_MS = 10_000;
const SCHREIBEN_MIT_KEY_FRIST_MS = 15_000;

async function fristenBeiSchweigendemStripe(aufruf) {
  let fristen;
  await withStripeStub(antwortetNie, async () => {
    fristen = await mitKurzerFrist(() => assert.rejects(aufruf(), { name: "TimeoutError" }));
  });
  return fristen;
}

test("Stripe-Fristen: antwortet Stripe auf retrievePaymentMethodType nicht, bricht der Aufruf nach 10 Sekunden ab", async () => {
  const fristen = await fristenBeiSchweigendemStripe(() => stripeBilling.retrievePaymentMethodType("pm_1"));
  assert.deepEqual(fristen, [LESEN_FRIST_MS]);
});

test("Stripe-Fristen: antwortet Stripe auf retrievePriceAmount nicht, bricht der Aufruf nach 10 Sekunden ab", async () => {
  const fristen = await fristenBeiSchweigendemStripe(() => stripeBilling.retrievePriceAmount("price_1"));
  assert.deepEqual(fristen, [LESEN_FRIST_MS]);
});

test("Stripe-Fristen: antwortet Stripe auf retrieveSubscription nicht, bricht der Aufruf nach 10 Sekunden ab", async () => {
  const fristen = await fristenBeiSchweigendemStripe(() => stripeBilling.retrieveSubscription("sub_1"));
  assert.deepEqual(fristen, [LESEN_FRIST_MS]);
});

test("Stripe-Fristen: antwortet Stripe auf createSubscriptionCheckoutSession nicht, bricht der Aufruf nach 15 Sekunden ab", async () => {
  const fristen = await fristenBeiSchweigendemStripe(() =>
    stripeBilling.createSubscriptionCheckoutSession({
      tenantRef: "tenant_a",
      customerId: "cus_1",
      priceId: "price_1",
      planSlug: "starter",
      oberflaeche: { art: "seite", successUrl: "https://example.test/ok", cancelUrl: "https://example.test/abbruch" },
    }),
  );
  assert.deepEqual(fristen, [SCHREIBEN_MIT_KEY_FRIST_MS]);
});

test("Stripe-Fristen: antwortet Stripe auf listOpenCheckoutSessions nicht, bricht der Aufruf nach 10 Sekunden ab", async () => {
  const fristen = await fristenBeiSchweigendemStripe(() => stripeBilling.listOpenCheckoutSessions("cus_1"));
  assert.deepEqual(fristen, [LESEN_FRIST_MS]);
});

test("Stripe-Fristen: antwortet Stripe auf expireCheckoutSession nicht, bricht der Aufruf nach 15 Sekunden ab", async () => {
  const fristen = await fristenBeiSchweigendemStripe(() => stripeBilling.expireCheckoutSession("cs_1"));
  assert.deepEqual(fristen, [SCHREIBEN_MIT_KEY_FRIST_MS]);
});

test("Stripe-Fristen: antwortet Stripe auf retrieveCheckoutSessionStatus nicht, bricht der Aufruf nach 10 Sekunden ab", async () => {
  const fristen = await fristenBeiSchweigendemStripe(() => stripeBilling.retrieveCheckoutSessionStatus("cs_1"));
  assert.deepEqual(fristen, [LESEN_FRIST_MS]);
});
