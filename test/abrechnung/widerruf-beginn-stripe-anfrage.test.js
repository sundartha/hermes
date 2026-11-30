import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/stripe.ts";
import { checkoutSessionIdempotencyKey } from "../../src/billing/subscribe.ts";
import { makeStripeStub } from "../helpers.js";

const withStripeStub = makeStripeStub(config, "sk_test_widerruf_anfrage");
const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
const AT = "2026-12-01T10:00:00.000Z";
const BASIS = {
  tenantRef: "tenant_a",
  customerId: "cus_1",
  priceId: "price_starter",
  planSlug: "starter",
  successUrl: "https://agent.test/ok",
  cancelUrl: "https://agent.test/no",
};

async function body(extra) {
  let captured;
  await withStripeStub(
    async (_url, opts) => {
      captured = opts.body;
      return okJson({ id: "cs_1", url: "https://stripe.test/c/cs_1" });
    },
    () => stripeBilling.createSubscriptionCheckoutSession({ ...BASIS, ...extra }),
  );
  return captured;
}

test("Stripe-Anfrage: Zustimmung steht in den Metadaten der Session und des Abos", async () => {
  const b = await body({ widerrufBeginn: { at: AT, version: "widerruf-beginn-v1" } });
  assert.equal(b.get("metadata[widerruf_beginn_at]"), AT);
  assert.equal(b.get("metadata[widerruf_beginn_text]"), "widerruf-beginn-v1");
  assert.equal(b.get("subscription_data[metadata][widerruf_beginn_at]"), AT);
  assert.equal(b.get("subscription_data[metadata][widerruf_beginn_text]"), "widerruf-beginn-v1");
});

test("Stripe-Anfrage: ohne Zustimmung keine Widerruf-Metadaten", async () => {
  const b = await body({});
  assert.equal(b.get("metadata[widerruf_beginn_at]"), null);
  assert.equal(b.get("subscription_data[metadata][widerruf_beginn_at]"), null);
  assert.equal(b.get("metadata[widerruf_beginn_text]"), null);
  assert.equal(b.get("subscription_data[metadata][widerruf_beginn_text]"), null);
});

test("Idempotenzschluessel: der Zustimmungszeitpunkt gehoert dazu, ohne ihn bleibt der Schluessel wie bisher", () => {
  const ohne = checkoutSessionIdempotencyKey({ tenant: "t", planSlug: "starter", priceId: "p", customerId: "c" });
  assert.equal(ohne, "subcs_t_starter_p_c");
  const mit = checkoutSessionIdempotencyKey({ tenant: "t", planSlug: "starter", priceId: "p", customerId: "c", widerrufBeginnAt: AT });
  assert.equal(mit, `subcs_t_starter_p_c_${AT}`);
});
