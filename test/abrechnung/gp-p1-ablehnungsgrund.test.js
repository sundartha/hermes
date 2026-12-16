import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/stripe.ts";
import { makeStripeStub } from "../helpers.js";

const withStripeStub = makeStripeStub(config, "sk_test_gpp1");

const DECLINE_HTTP_STATUS = 402;
const DECLINE_BODY = {
  error: {
    code: "card_declined",
    decline_code: "insufficient_funds",
    type: "card_error",
    message: "Your card was declined.",
  },
};
const KUNDENMAIL = "kunde@example.invalid";
const DECLINE_BODY_MIT_PII = {
  error: {
    ...DECLINE_BODY.error,
    payment_method: {
      id: "pm_gpp1",
      type: "link",
      billing_details: {
        email: KUNDENMAIL,
        name: "Max Mustermann",
        address: { line1: "Musterstrasse 1", city: "Muenster" },
      },
    },
  },
};

function declineResponse(body) {
  return async () => ({
    ok: false,
    status: DECLINE_HTTP_STATUS,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

const SUBSCRIPTION_ARGS = {
  tenantRef: "t_gpp1",
  customerId: "cus_gpp1",
  priceId: "price_gpp1",
  paymentMethodId: "pm_gpp1",
  idempotencyKey: "gpp1-sub",
};

test("GP-P1 (Frage 6): createSubscription-402 protokolliert keine Kundendaten mehr", async () => {
  const err = await withStripeStub(declineResponse(DECLINE_BODY_MIT_PII), async () => {
    try {
      await stripeBilling.createSubscription(SUBSCRIPTION_ARGS);
      throw new Error("KEIN FEHLER");
    } catch (err2) {
      return err2;
    }
  });
  assert.match(err.message, /HTTP 402/);
  assert.match(err.message, /decline_code=insufficient_funds/);
  assert.doesNotMatch(err.message, /example\.invalid|Mustermann|Musterstrasse/);
  assert.doesNotMatch(err.message, /"billing_details"/);
});
