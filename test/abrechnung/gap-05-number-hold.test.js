import { test } from "node:test";
import assert from "node:assert/strict";
import { makeStripeStub } from "../helpers.js";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/eingang.ts";

test("GAP-05 SOLL: allow_promotion_codes darf nicht bedingungslos gesetzt sein (nur mit expliziter Coupon-Allowlist)", async () => {
  const withStripeStub = makeStripeStub(config, "sk_test_gap05");
  let captured;
  await withStripeStub(
    async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ id: "cs_1", client_secret: "cs_1_secret_erfunden" }) };
    },
    () =>
      stripeBilling.createSubscriptionCheckoutSession({
        tenantRef: "t_gap05",
        customerId: "cus_1",
        priceId: "price_starter",
        planSlug: "starter",
        returnUrl: "https://agent.test/zurueck",
      }),
  );
  assert.notEqual(
    captured.opts.body.get("allow_promotion_codes"),
    "true",
    "SOLL: allow_promotion_codes darf nur GEMEINSAM mit einer expliziten Coupon-Allowlist " +
      "gesetzt werden (heute: bedingungslos 'true', src/billing/stripe.js:279 - jeder " +
      "beliebige Stripe-Gutscheincode wird angenommen)",
  );
});
