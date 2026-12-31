import test from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const KASSE = "cs_x";

const SECRET = "cl1-cancel-lockout-secret-0123456789";
const CUSTOMER = "cus_cl1";
const CONFIG = {
  paymentEnabled: true,
  publicUrl: "https://test.local",
  sessionSecret: SECRET,
  stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
};

async function setupRoute({ tenantId, priorSubscriptionId = "sub_prior" }) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (sql, params) => db.query(sql, params), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  const sub = tenantId.replace(/^t_/, "");
  const angemeldet = await accounts.upsertOnFirstLogin({ sub, email: `${tenantId}@kunde.de` });
  assert.equal(angemeldet.tenantId, tenantId);
  assert.equal(angemeldet.status, "suspended", "ein neuer Kunde ohne Abo ist nach der Anmeldung gesperrt");
  await store.setTenantStripe(tenantId, { customerId: CUSTOMER, paymentMethodId: "pm_cl1" });
  await store.setTenantSubscription(tenantId, { subscriptionId: priorSubscriptionId, planSlug: "starter", currentPeriodEnd: 1893456000 });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const billing = {
    listOpenCheckoutSessions: async () => [],
    expireCheckoutSession: async () => {},
    listCustomerSubscriptions: async () => [],
    createSubscriptionCheckoutSession: async () => ({ sessionId: KASSE, clientSecret: "cs_x_secret_erfunden" }),
  };
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit: () => {},
      config: withConfigNamespaces(CONFIG),
      billing,
      accounts,
      sessions,
      provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    }),
  );
  const server = await new Promise((resolve) => {
    const sv = app.listen(0, "127.0.0.1", () => resolve(sv));
  });
  async function loginAs() {
    const { id: sessionId } = await sessions.create({ sub, tenantId, ttlSeconds: 3600 });
    return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sessionId, SECRET))}`;
  }

  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    accounts,
    sessions,
    loginAs,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function oeffneKasse(ctx, plan, cookie) {
  return request("POST", `${ctx.base}/api/self-service/billing/checkout-session`, {
    cookie,
    body: { plan },
  });
}

test("Spec-Test 3: nach deleted (echter Store) öffnet die Kasse wieder statt mit 409 abzulehnen (der Ausweg existiert)", async () => {
  const tenantId = "t_cl1_route_deleted";
  const ctx = await setupRoute({ tenantId });
  try {
    await abgleichMitAbos({
      tenant: tenantId,
      store: ctx.store,
      abos: [stripeAbo({ id: "sub_prior", status: "canceled" })],
      accounts: ctx.accounts,
      sessions: ctx.sessions,
    });
    const cookie = await ctx.loginAs();
    const res = await oeffneKasse(ctx, "starter", cookie);
    assert.notEqual(res.status, HTTP_CONFLICT, "deleted hat die Referenz entwertet - kein Ausweg-los-Zustand mehr");
    assert.equal(res.status, HTTP_OK);
    assert.equal(JSON.parse(res.body).kasse, KASSE, "ohne laufendes Abo -> neue Checkout-Session");
  } finally {
    await ctx.close();
  }
});
