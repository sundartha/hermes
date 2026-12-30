import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import {
  webAuth,
  webAuthAllowPending,
  makeAccounts,
  makeSessions,
  makeWebAuthRoutes,
  SESSION_COOKIE_NAME,
} from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { TENANT_STATUS, tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { anstossImProbelauf } from "../helpers/anstoss-im-probelauf.js";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";

const SECRET = "mirror-hydration-secret-0123456789";
const SUB = "sub-mirror";
const EMAIL = "mirror@kunde.test";
const TENANT = tenantIdForSubject(SUB);
const CUSTOMER = "cus_mirror";
const PAYMENT_METHOD = "pm_mirror";
const SESSION = "cs_mirror";
const PERIOD_END = 1893456000;
const PERIOD_START = 1890864000;
const PLAN = "starter";
const SESSION_TTL_S = 3600;

const CONFIG = Object.freeze({
  paymentEnabled: true,
  publicUrl: "https://test.local",
  sessionSecret: SECRET,
  stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  stripeStarterPriceId: "price_starter",
  stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
  stripeBusinessPriceId: "price_business",
  minutenJeTarif: KONTINGENT_JE_TARIF,
});

function fakeBilling() {
  const abos = [];
  return {
    bezahlt: () => abos.push(stripeAbo()),
    createCustomer: async () => ({ customerId: CUSTOMER }),
    listOpenCheckoutSessions: async () => [],
    expireCheckoutSession: async () => {},
    createSubscriptionCheckoutSession: async () => ({ sessionId: SESSION, clientSecret: `${SESSION}_secret_erfunden` }),
    getCheckoutSessionResult: async () => ({
      customerId: CUSTOMER,
      paymentMethodId: PAYMENT_METHOD,
    }),
    getSubscriptionCheckoutResult: async () => ({
      customerId: CUSTOMER,
      paymentMethodId: PAYMENT_METHOD,
      subscriptionId: "sub_new",
      currentPeriodStart: PERIOD_START,
      currentPeriodEnd: PERIOD_END,
      planSlug: PLAN,
    }),
    createSubscription: async () => ({ subscriptionId: "sub_new", currentPeriodEnd: PERIOD_END }),
    listCustomerSubscriptions: async (customerId) => (customerId === CUSTOMER ? abos : []),
    retrievePaymentMethodType: async () => "card",
  };
}

function stripeAbo() {
  return {
    id: "sub_new",
    object: "subscription",
    customer: CUSTOMER,
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: { id: PAYMENT_METHOD, object: "payment_method", type: "card" },
    items: {
      object: "list",
      data: [{ id: "si_sub_new", price: { id: "price_starter" }, current_period_start: PERIOD_START, current_period_end: PERIOD_END }],
    },
  };
}

async function setup() {
  const { store, db, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });

  const billing = fakeBilling();
  const app = express();
  app.use(express.json());
  app.use(
    makeWebAuthRoutes({
      secret: SECRET,
      ttlSeconds: SESSION_TTL_S,
      accounts,
      sessions,
      audit: { record: async () => {} },
      devLoginEnabled: true,
    }),
  );
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit: () => {},
      config: withConfigNamespaces({ ...CONFIG }),
      billing,
      accounts,
      sessions,
      provision: anstossImProbelauf(store),
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    db,
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    accounts,
    bezahlt: billing.bezahlt,
    close: () => new Promise((r) => server.close(r)),
  };
}

function sessionCookieFrom(setCookie) {
  for (const c of setCookie || []) {
    if (c.startsWith(`${SESSION_COOKIE_NAME}=`)) return c.split(";")[0];
  }
  return null;
}

async function devLogin(s) {
  const res = await request("POST", `${s.base}/auth/dev-login`, { body: { sub: SUB, email: EMAIL } });
  const cookie = sessionCookieFrom(res.cookies);
  assert.ok(cookie, "dev-login setzt ein Session-Cookie");
  return cookie;
}

const oeffneKasse = (base, cookie, plan) =>
  request("POST", `${base}/api/self-service/billing/checkout-session`, { cookie, body: { plan } });
const billingReturn = (base, cookie, query) =>
  request("GET", `${base}/api/self-service/billing/return?${query}`, { cookie });
const kunden = async (db) => (await db.query("SELECT id, status FROM tenant ORDER BY id")).rows;
const nummernInEinrichtung = async (store, tenantId) =>
  (await store.nummernbildVon(tenantId)).numbers.filter((n) => n.status === NUMBER_STATUS.PROVISIONING);

test("(1) frischer Signup: Kasse oeffnen -> 200 (kein 502), der Kunde bleibt suspended", async () => {
  const s = await setup();
  try {
    const cookie = await devLogin(s);
    const res = await oeffneKasse(s.base, cookie, PLAN);
    assert.equal(res.status, 200, "die Kasse darf nicht 502en (Kunde in der Datenbank)");
    assert.deepEqual(
      (await kunden(s.db)).filter(({ id }) => id === TENANT),
      [{ id: TENANT, status: TENANT_STATUS.SUSPENDED }],
      "erst die Zahlung schaltet den Kunden frei",
    );
  } finally {
    await s.close();
  }
});

test("(2) ganze Kette: Rueckkehr bucht+aktiviert+provisioniert auf dem realen Signup-State", async () => {
  const s = await setup();
  try {
    const cookie = await devLogin(s);
    const chk = await oeffneKasse(s.base, cookie, PLAN);
    assert.equal(chk.status, 200);
    s.bezahlt();

    const ret = await billingReturn(s.base, cookie, `session_id=${SESSION}&plan=${PLAN}`);
    assert.equal(ret.status, 302);
    fuehrtAuf(ret.location, mitTarif(ZIEL.FERTIG, PLAN), "das Abo ist gebucht");

    const gelesen = await s.store.aboGelesen(TENANT);
    assert.equal(gelesen.abo.subscriptionId, "sub_new", "Abo in der Datenbank");
    assert.equal(gelesen.abo.planSlug, PLAN, "Tarif aus dem Abo bei Stripe gebucht");
    assert.equal((await s.store.tenantSubscription(TENANT)).zustand, "aktiv", "die Rueckkehr gleicht die Kopie bei Stripe ab");
    assert.equal(gelesen.stripe.paymentMethodId, PAYMENT_METHOD, "Karte aus dem Abo gebunden");
    assert.equal(gelesen.felder.kycLevel, "card", "KYC auf CARD gehoben");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "active", "Tenant ueber accounts.setStatus aktiviert");
    assert.equal(
      (await nummernInEinrichtung(s.store, TENANT)).length,
      1,
      "genau eine Dry-Run-Nummer (Provisioning ueberlebte den Mirror-Status-Sync)",
    );
  } finally {
    await s.close();
  }
});

test("(3) zweiter Login dedupt; ensureTenant(unbekannt) -> false, fabriziert nichts", async () => {
  const s = await setup();
  try {
    await devLogin(s);
    const nachErstem = await kunden(s.db);
    await devLogin(s);
    assert.deepEqual(await kunden(s.db), nachErstem, "kein zweiter Kunde");

    const r = await s.store.ensureTenant("t_does-not-exist");
    assert.equal(r, false, "unbekannte Id -> false");
    assert.deepEqual(await kunden(s.db), nachErstem, "kein Tenant aus dem Nichts erfunden");
  } finally {
    await s.close();
  }
});
