import { test } from "node:test";
import assert from "node:assert/strict";
import request from ".././gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { makePgTestStore } from ".././pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { withConfigNamespaces } from ".././config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";

const SECRET = "subscribe-web-secret-0123456789";
const SUB_B = "sub-b";
const TENANT_B = "t_sub-b";
const CONFIG = {
  paymentEnabled: true,
  minutenJeTarif: KONTINGENT_JE_TARIF,
  publicUrl: "https://test.local",
  sessionSecret: SECRET,
  stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
};
const PREIS_JE_TARIF = { starter: CONFIG.stripeStarterPriceId, business: CONFIG.stripeBusinessPriceId };

function fakeBilling(spy = {}) {
  return {
    listCustomerSubscriptions: async () => (spy.priceId ? [stripeAbo(spy.priceId)] : []),
    retrievePaymentMethodType: async () => "card",
  };
}

function stripeAbo(preis) {
  return {
    id: "sub_new",
    object: "subscription",
    customer: "cus_b",
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: { id: "pm_b", object: "payment_method", type: "card" },
    items: {
      object: "list",
      data: [{ id: "si_sub_new", price: { id: preis }, current_period_start: 1890864000, current_period_end: 1893456000 }],
    },
  };
}

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function setup({ card = true, billing } = {}) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  await accounts.upsertOnFirstLogin({ sub: SUB_B, email: "b@kunde.de" });
  if (card) {
    await store.setTenantStripe(TENANT_B, { customerId: "cus_b", paymentMethodId: "pm_b" });
  }
  await accounts.setStatus(TENANT_B, "active");
  const { id: sessionId } = await sessions.create({ sub: SUB_B, tenantId: TENANT_B, ttlSeconds: 3600 });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const billingSpy = {};
  const provisionSpy = [];
  const app = express();
  app.use(express.json());
  const cfg = withConfigNamespaces(CONFIG);
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit: () => {},
      config: cfg,
      billing: billing ?? fakeBilling(billingSpy),
      accounts,
      sessions,
      provision: async (t) => provisionSpy.push(t),
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    accounts,
    billingSpy,
    provisionSpy,
    cookieB: cookieFor(sessionId),
    close: () => new Promise((r) => server.close(r)),
  };
}

function bezahltUndZurueck(s, plan, cookie = s.cookieB) {
  s.billingSpy.priceId = PREIS_JE_TARIF[plan];
  return request("GET", `${s.base}/api/self-service/billing/return?session_id=cs_b&plan=${plan}`, { cookie });
}
const getState = (s, cookie = s.cookieB) =>
  request("GET", `${s.base}/api/self-service/state`, { cookie });

test("(a) Happy: Rueckkehr von der Bezahlseite mit Abo bei Stripe -> Abo persistiert + Tenant aktiv (accounts.setStatus)", async () => {
  const s = await setup();
  try {
    const res = await bezahltUndZurueck(s, "starter");
    assert.equal(res.status, 302);
    fuehrtAuf(res.location, mitTarif(ZIEL.FERTIG, "starter"), "das Abo ist aktiv");
    const gelesen = await s.store.aboGelesen(TENANT_B);
    assert.equal(gelesen.abo.subscriptionId, "sub_new");
    assert.equal(gelesen.abo.planSlug, "starter");
    assert.equal((await s.store.tenantSubscription(TENANT_B)).zustand, "aktiv", "die Kopie kommt aus dem Abgleich bei Stripe");
    const acct = await s.accounts.resolve(SUB_B);
    assert.equal(acct.status, "active", "Tenant ueber accounts.setStatus aktiviert");
    assert.equal((await s.store.tenantSubscription(TENANT_B)).currentPeriodEnd, 1893456000);
    assert.equal(gelesen.felder.kycLevel, "card", "KYC auf CARD gehoben");
    assert.deepEqual(s.provisionSpy, [TENANT_B], "Provisioning genau 1x mit dem eigenen Tenant");
  } finally {
    await s.close();
  }
});

test("(b) state zeigt das Abo (planSlug/currentPeriodEnd), KEIN subscriptionId-Leak", async () => {
  const s = await setup();
  try {
    await bezahltUndZurueck(s, "business");
    const st = JSON.parse((await getState(s)).body);
    assert.equal(st.subscription.planSlug, "business");
    assert.equal(st.subscription.currentPeriodEnd, 1893456000);
    assert.equal("subscriptionId" in st.subscription, false, "sub_-Referenz nicht in der UI-View");
  } finally {
    await s.close();
  }
});

function throwingBilling() {
  const boom = (op) => async () => {
    throw new Error(`Stripe ${op} fehlgeschlagen: HTTP 500`);
  };
  return {
    createCustomer: boom("createCustomer"),
    listOpenCheckoutSessions: boom("listOpenCheckoutSessions"),
    expireCheckoutSession: boom("expireCheckoutSession"),
    createSubscriptionCheckoutSession: boom("createSubscriptionCheckoutSession"),
    listCustomerSubscriptions: boom("listCustomerSubscriptions"),
  };
}

test("(h) Kasse oeffnen: unerwarteter Stripe-Wurf -> 502 billing_unavailable (kein Hang)", async () => {
  const s = await setup({ billing: throwingBilling() });
  try {
    const res = await request("POST", `${s.base}/api/self-service/billing/checkout-session`, {
      cookie: s.cookieB,
      body: { plan: "starter" },
    });
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.body).error, "billing_unavailable");
  } finally {
    await s.close();
  }
});

test("(j) billing/return: unerwarteter Stripe-Wurf -> 302 Redirect sub=pending, keine Aufforderung zum zweiten Kauf (kein Hang)", async () => {
  const s = await setup({ billing: throwingBilling() });
  try {
    const res = await request("GET", `${s.base}/api/self-service/billing/return?session_id=cs_x&plan=starter`, {
      cookie: s.cookieB,
    });
    assert.equal(res.status, 302);
    fuehrtAuf(res.headers.location, mitTarif(ZIEL.GLEICH, "starter"), "Stripe antwortet nicht wie erwartet");
  } finally {
    await s.close();
  }
});
