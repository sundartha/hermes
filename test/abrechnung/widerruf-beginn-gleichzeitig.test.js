import assert from "node:assert/strict";
import { mock, test } from "node:test";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { speicherBereiche } from "../../src/store.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const SUB = "sub-widerruf-gleichzeitig";
const TENANT = "t_sub-widerruf-gleichzeitig";
const START_MS = Date.parse("2026-12-01T10:00:00.000Z");
const CONFIG = {
  paymentEnabled: true,
  publicUrl: "https://test.local",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeCustomerRetryDelayMs: 0,
};

function fakeBilling(spy) {
  return {
    createSetupCheckoutSession: async () => ({ url: "https://stripe.test/c/setup", sessionId: "cs_setup" }),
    createSubscriptionCheckoutSession: async (p) => {
      spy.sessions.push(p);
      return { url: "https://stripe.test/c/sub", sessionId: "cs_sub" };
    },
  };
}

async function setup() {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: TENANT, status: "active", idpSubject: SUB });
  store.setTenantStripe(TENANT, { customerId: "cus_g" });
  const spy = { sessions: [] };
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub: SUB,
    tenantId: TENANT,
    email: "gleichzeitig@kunde.de",
    audit: () => {},
    config: withConfigNamespaces(CONFIG),
    billing: fakeBilling(spy),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
  });
  return { ...app, store, spy };
}

const checkout = (s) =>
  request("POST", `${s.base}/api/self-service/billing/setup-checkout`, {
    cookie: s.cookie,
    body: { plan: "starter", widerrufBeginn: true },
  });

test("zwei gleichzeitige Erstzustimmungen: ein Zeitpunkt am Mandanten, gleicher Idempotenzschlüssel in beiden Stripe-Sessions", async () => {
  mock.timers.enable({ apis: ["Date"], now: START_MS });
  const s = await setup();
  let verstrichenMs = 0;
  mock.method(Date, "now", () => {
    mock.timers.tick(1000);
    return START_MS + (verstrichenMs += 1000);
  });
  try {
    const [a, b] = await Promise.all([checkout(s), checkout(s)]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(s.spy.sessions.length, 2);
    const [erste, zweite] = s.spy.sessions;
    const gespeichert = await speicherBereiche(s.store).widerruf.tenantWiderrufBeginn(TENANT);
    assert.deepEqual(erste.widerrufBeginn, gespeichert);
    assert.deepEqual(zweite.widerrufBeginn, gespeichert);
    assert.equal(erste.idempotencyKey, zweite.idempotencyKey);
    assert.ok(erste.idempotencyKey.endsWith(`_${gespeichert.at}`));
  } finally {
    mock.restoreAll();
    mock.timers.reset();
    await s.close();
  }
});
