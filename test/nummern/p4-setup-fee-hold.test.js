import { test } from "node:test";
import assert from "node:assert/strict";
import { makeStripeStub } from "../helpers.js";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/eingang.ts";

test("createSubscriptionCheckoutSession traegt payment_method_collection=always UND allow_promotion_codes=true", async () => {
  const withStripeStub = makeStripeStub(config, "sk_test_p4setupfee");
  let captured;
  await withStripeStub(
    async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ id: "cs_1", url: "https://stripe.test/c/cs_1" }) };
    },
    () =>
      stripeBilling.createSubscriptionCheckoutSession({
        tenantRef: "t_p4setupfee",
        customerId: "cus_1",
        priceId: "price_starter",
        planSlug: "starter",
        oberflaeche: { art: "seite", successUrl: "https://agent.test/ok", cancelUrl: "https://agent.test/no" },
      }),
  );
  assert.equal(captured.opts.body.get("payment_method_collection"), "always");
  assert.equal(captured.opts.body.get("allow_promotion_codes"), "true");
});
