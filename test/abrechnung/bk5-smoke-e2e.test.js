import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import crypto from "node:crypto";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { SMOKE_SITZUNGS_GEHEIMNIS, SMOKE_WEBHOOK_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import {
  webAuth,
  webAuthAllowPending,
  makeAccounts,
  makeSessions,
  signValue,
  SESSION_COOKIE_NAME,
} from "../../src/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
import * as ops from "../../src/store/state-ops.js";
import { requestNumberForPaidTenant } from "../../src/billing/provision-trigger.ts";
import { PROVISION_REASON } from "../../src/billing/provision-outcome.ts";
import {
  applyStripeWebhook,
  verifyStripeSignature,
  SUBSCRIPTION_EVENT,
} from "../../src/billing/webhook.ts";
import { PLAN_CATALOG } from "../../src/plans.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { stripeAboFuer } from "../helpers/abo-ueber-abgleich.js";

const SECRET = SMOKE_SITZUNGS_GEHEIMNIS;
const WEBHOOK_SECRET = SMOKE_WEBHOOK_GEHEIMNIS;
const SUB = "sub-bk5";
const TENANT = "t_sub-bk5";
const CUSTOMER = "cus_bk5";
const PAYMENT_METHOD = "pm_bk5";
const SESSION = "cs_bk5";
const WEBHOOK_SUB_ID = "sub_bk5_wh";
const PERIOD_END = 1893456000;
const PERIOD_START = 1890864000;
const NOW_S = 1_700_000_000;
const PLAN = "starter";
const INCLUDED_MIN = 30;
const VOICE_MINUTES_USED = 5;
const HIGH_CAP = 100;
const SESSION_TTL_S = 3600;
const USAGE_OCCURRED_AT = "2029-12-15T10:00:00.000Z";
const RETURN_SUB_OK = "/app?sub=ok";

const CONFIG = Object.freeze({
  paymentEnabled: true,
  publicUrl: "https://test.local",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
});

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

function fakeBilling(spy = {}) {
  return {
    createCustomer: async () => ({ customerId: CUSTOMER }),
    createSetupCheckoutSession: async (p) => {
      spy.successUrl = p.successUrl;
      return { url: "https://stripe.test/c/cs_bk5", sessionId: SESSION };
    },
    createSubscriptionCheckoutSession: async (p) => {
      spy.subCheckoutParams = p;
      spy.successUrl = p.successUrl;
      return { url: "https://stripe.test/c/cs_bk5", sessionId: SESSION };
    },
    getCheckoutSessionResult: async () => ({
      customerId: CUSTOMER,
      paymentMethodId: PAYMENT_METHOD,
    }),
    getSubscriptionCheckoutResult: async (sessionId) => {
      spy.resultSessionId = sessionId;
      return {
        customerId: CUSTOMER,
        paymentMethodId: PAYMENT_METHOD,
        subscriptionId: "sub_new",
        currentPeriodStart: PERIOD_START,
        currentPeriodEnd: PERIOD_END,
        planSlug: PLAN,
      };
    },
    createSubscription: async (p) => {
      spy.subParams = p;
      return { subscriptionId: "sub_new", currentPeriodEnd: PERIOD_END };
    },
    listCustomerSubscriptions: async (customerId) => (customerId === CUSTOMER ? [aboBeiStripe()] : []),
    retrievePaymentMethodType: async () => "card",
  };
}

function aboBeiStripe() {
  return stripeAboFuer({
    config: { billing: CONFIG },
    planSlug: PLAN,
    aboKennung: "sub_new",
    kunde: CUSTOMER,
    zahlungsart: { id: PAYMENT_METHOD, object: "payment_method", type: "card" },
  });
}

function realProvision(store) {
  return async (tenantId) => {
    const result = requestNumberForPaidTenant(store.load(), {
      tenantId,
      maxNumbers: HIGH_CAP,
      maxNumbersPerTenant: HIGH_CAP,
    });
    await store.save();
    if (!result.ok) return { ok: false, fehler: result.fehler };
    return { ok: true, wert: { reason: PROVISION_REASON.DRY_RUN, numberId: result.wert.number.id } };
  };
}

async function loginTenantSpiegelnUndStripeKundeHinterlegen({ accounts, store }) {
  const login = await accounts.upsertOnFirstLogin({ sub: SUB, email: "bk5@kunde.de" });
  assert.equal(login.tenantId, TENANT, "Build: Login legt den erwarteten Tenant an");
  assert.equal(await store.ensureTenant(login.tenantId), true, "Build: Store spiegelt den Tenant aus der DB");
  const s = store.load();
  ops.registerTenant(s, login.tenantId, { firstName: "Kunde", lastName: "BK5", idpSubject: SUB });
  ops.setTenantStripe(s, login.tenantId, { customerId: CUSTOMER });
  store.save();
  await store.drainFlushes();
}

async function setup({ activated = false } = {}) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  await loginTenantSpiegelnUndStripeKundeHinterlegen({ accounts, store });
  if (activated) {
    await accounts.setStatus(TENANT, "active");
    await store.ensureTenant(TENANT);
  }
  const { id: sessionId } = await sessions.create({
    sub: SUB,
    tenantId: TENANT,
    ttlSeconds: SESSION_TTL_S,
  });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const billingSpy = {};
  const app = express();
  app.use(express.json());
  app.get("/api/plans", (_req, res) => res.json(PLAN_CATALOG));
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit: () => {},
      config: withConfigNamespaces({ ...CONFIG }),
      billing: fakeBilling(billingSpy),
      accounts,
      provision: realProvision(store),
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    accounts,
    sessions,
    billingSpy,
    cookie: cookieFor(sessionId),
    close: () => new Promise((r) => server.close(r)),
  };
}

const getState = (s) => request("GET", `${s.base}/api/self-service/state`, { cookie: s.cookie });
const setupCheckout = (s, plan) =>
  request("POST", `${s.base}/api/self-service/billing/setup-checkout`, {
    cookie: s.cookie,
    body: { plan, widerrufBeginn: true },
  });
const billingReturn = (s, query) =>
  request("GET", `${s.base}/api/self-service/billing/return?${query}`, { cookie: s.cookie });

async function subscribeViaReturn(s) {
  const ret = await billingReturn(s, `session_id=${SESSION}&plan=${PLAN}`);
  assert.equal(ret.location, RETURN_SUB_OK, "Build: Abo-Aktivierung via Rueckkehr erwartet");
}

const requestedNumbersFor = (store, tenantId) =>
  store
    .load()
    .numbers.filter((n) => n.tenantId === tenantId && n.status === NUMBER_STATUS.REQUESTED);

async function seedVoiceMinute(store, tenantId, quantity) {
  const event = ops.recordUsageEvent(store.load(), {
    tenantId,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity,
    costCents: 0,
  });
  event.occurredAt = USAGE_OCCURRED_AT;
  store.save();
  await store.drainFlushes();
}

test("(1) GET /api/plans (pre-Auth) liefert den Katalog ohne PII", async () => {
  const s = await setup();
  try {
    const res = await request("GET", `${s.base}/api/plans`);
    assert.equal(res.status, 200);
    const plans = JSON.parse(res.body);
    assert.equal(plans.length, 2);
    assert.deepEqual(
      plans.map((p) => p.slug),
      ["starter", "business"],
    );
    assert.deepEqual(
      plans.map((p) => p.amountCents),
      [499, 999],
    );
    assert.equal(
      plans.every((p) => p.currency === "eur"),
      true,
    );
  } finally {
    await s.close();
  }
});

test("(2) /state vor Abo -> kein Plan, kein quota, keine Nummer, keine Karte", async () => {
  const s = await setup({ activated: true });
  try {
    const res = await getState(s);
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.subscription.planSlug, null);
    assert.equal(body.quota, null);
    assert.equal(body.agent.number, "");
    assert.equal(body.hasCard, false);
  } finally {
    await s.close();
  }
});

test("(3) setup-checkout {plan:starter} -> successUrl traegt &plan=starter, Price im Checkout", async () => {
  const s = await setup();
  try {
    const res = await setupCheckout(s, PLAN);
    assert.equal(res.status, 200);
    assert.equal(s.billingSpy.successUrl.includes(`&plan=${PLAN}`), true);
    assert.equal(s.billingSpy.subCheckoutParams.priceId, "price_starter");
  } finally {
    await s.close();
  }
});

test("(4) Rueckkehr bucht+aktiviert+provisioniert genau eine Dry-Run-Nummer", async () => {
  const s = await setup();
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=${PLAN}`);
    assert.equal(ret.status, 302);
    assert.equal(ret.location, RETURN_SUB_OK);
    const tenant = s.store.load().tenants.find((x) => x.id === TENANT);
    assert.equal(tenant.stripeSubscriptionId, "sub_new", "Abo persistiert");
    assert.equal(tenant.stripePlanSlug, PLAN, "Tarif aus dem Abo bei Stripe gebucht");
    assert.equal(tenant.kycLevel, "card", "KYC auf CARD gehoben");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "active", "Tenant ueber accounts.setStatus aktiviert");
    assert.equal("subParams" in s.billingSpy, false, "kein zweiter Geld-Call (createSubscription)");
    assert.equal(requestedNumbersFor(s.store, TENANT).length, 1, "genau eine Dry-Run-Nummer");
  } finally {
    await s.close();
  }
});

test("(5) signierter active-Webhook ist idempotent (weiterhin eine Nummer)", async () => {
  const s = await setup();
  try {
    await subscribeViaReturn(s);
    const body = JSON.stringify({
      type: SUBSCRIPTION_EVENT.CREATED,
      data: {
        object: {
          id: WEBHOOK_SUB_ID,
          status: "active",
          current_period_end: PERIOD_END,
          metadata: { tenant_ref: TENANT, plan_slug: PLAN },
        },
      },
    });
    const mac = crypto.createHmac("sha256", WEBHOOK_SECRET).update(`${NOW_S}.${body}`).digest("hex");
    assert.equal(
      verifyStripeSignature({
        rawBody: body,
        signatureHeader: `t=${NOW_S},v1=${mac}`,
        secret: WEBHOOK_SECRET,
        nowS: NOW_S,
      }),
      true,
      "HMAC verifiziert",
    );
    await applyStripeWebhook(JSON.parse(body), {
      store: s.store,
      accounts: s.accounts,
      sessions: s.sessions,
      audit: () => {},
      req: {},
      provision: realProvision(s.store),
    });
    assert.equal(requestedNumbersFor(s.store, TENANT).length, 1, "Webhook kauft nicht doppelt");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "active", "Status durch idempotenten Webhook unveraendert");
  } finally {
    await s.close();
  }
});

test("(6) /state nach Abo zeigt Plan + volles Kontingent, ohne Id-Leak", async () => {
  const s = await setup();
  try {
    await subscribeViaReturn(s);
    const res = await getState(s);
    const body = JSON.parse(res.body);
    assert.equal(body.subscription.planSlug, PLAN);
    assert.equal(body.subscription.currentPeriodEnd, PERIOD_END);
    assert.deepEqual(body.quota, {
      includedMinutes: INCLUDED_MIN,
      usedMinutes: 0,
      remainingMinutes: INCLUDED_MIN,
      exhausted: false,
    });
    assert.equal("subscriptionId" in body.subscription, false, "kein sub_-Id-Leak in der View");
    assert.equal(body.agent.number, "", "Dry-Run: noch keine aktive E.164-Nummer");
  } finally {
    await s.close();
  }
});

test("(7) /state leitet das verbrauchte Kontingent live aus dem Ledger ab", async () => {
  const s = await setup();
  try {
    await subscribeViaReturn(s);
    await seedVoiceMinute(s.store, TENANT, VOICE_MINUTES_USED);
    const res = await getState(s);
    const body = JSON.parse(res.body);
    assert.equal(body.quota.usedMinutes, VOICE_MINUTES_USED);
    assert.equal(body.quota.remainingMinutes, INCLUDED_MIN - VOICE_MINUTES_USED);
  } finally {
    await s.close();
  }
});
