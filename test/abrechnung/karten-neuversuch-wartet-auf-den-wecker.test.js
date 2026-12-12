import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeBillingRoutes } from "../../src/routes/api-billing.ts";
import { CustomerMissingError } from "../../src/billing/errors.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { BOOTSTRAP_TENANT_ID, makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;
const NEUVERSUCH_WARTEZEIT_MS = 37;
const ALTER_KUNDE = "cus_bei_stripe_geloescht";
const NEUER_KUNDE = "cus_neu_angelegt";
const SITZUNGS_URL = "https://stripe.test/c/cs_neuversuch";

function lauschen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("karten-neuversuch-wartet-auf-den-wecker: ist der Stripe-Kunde verschwunden, legt Hermes ihn neu an und stellt vor dem zweiten Checkout einen Wecker mit STRIPE_CUSTOMER_RETRY_DELAY_MS", async (t) => {
  const { store } = await makePgTestStore();
  store.setTenantStripe(BOOTSTRAP_TENANT_ID, { customerId: ALTER_KUNDE });
  const ablauf = [];
  const wecker = t.mock.method(globalThis, "setTimeout");
  const weckerAufrufe = wecker.mock;
  const neuversuchsWecker = () => weckerAufrufe.calls.filter(({ arguments: [, ms] }) => ms === NEUVERSUCH_WARTEZEIT_MS).length;
  const billing = {
    createCustomer: () => Promise.resolve({ customerId: NEUER_KUNDE }),
    createSetupCheckoutSession: ({ customerId }) => {
      ablauf.push(`checkout ${customerId} nach ${String(neuversuchsWecker())} Weckern`);
      if (customerId === ALTER_KUNDE) return Promise.reject(new CustomerMissingError("No such customer"));
      return Promise.resolve({ url: SITZUNGS_URL, sessionId: "cs_neuversuch" });
    },
  };
  const app = express();
  app.use(express.json());
  app.use(
    makeBillingRoutes({
      config: withConfigNamespaces({
        paymentEnabled: true,
        publicUrl: "https://agent.test",
        stripeCustomerRetryDelayMs: NEUVERSUCH_WARTEZEIT_MS,
      }),
      store,
      audit: () => {},
      billing,
      tenant: { requireTenant: () => BOOTSTRAP_TENANT_ID },
    }),
  );
  const server = await lauschen(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const antwort = await abrufMitFrist(`http://127.0.0.1:${String(server.address().port)}/api/billing/setup-checkout`, { method: "POST" });

  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await antwort.json(), { url: SITZUNGS_URL });
  assert.deepEqual(
    ablauf,
    [`checkout ${ALTER_KUNDE} nach 0 Weckern`, `checkout ${NEUER_KUNDE} nach 1 Weckern`],
    "zwischen dem gescheiterten und dem zweiten Checkout wartet Hermes ueber die Zeitquelle auf einen Wecker mit genau STRIPE_CUSTOMER_RETRY_DELAY_MS",
  );
});
