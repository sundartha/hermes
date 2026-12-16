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
  signValue,
  SESSION_COOKIE_NAME,
} from "../../src/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
import * as ops from "../../src/store/state-ops.js";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { stripeAboFuer } from "../helpers/abo-ueber-abgleich.js";

const SECRET = "p5-onboarding-secret-0123456789";
const SUB = "sub-p5";
const TENANT = "t_sub-p5";
const PERIOD_END = 1893456000;
const EINRICHTUNG_RUFNUMMER_CENT = 200;
const CONFIG = {
  paymentEnabled: true,
  minutenJeTarif: KONTINGENT_JE_TARIF,
  publicUrl: "https://test.local",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  paymentCurrency: "eur",
};

function fakeBilling() {
  const angelegt = [];
  return {
    createSubscription: async ({ planSlug }) => {
      angelegt.push(stripeAboFuer({ config: { billing: CONFIG }, planSlug, aboKennung: "sub_new", kunde: "cus_p5" }));
      return { subscriptionId: "sub_new", currentPeriodEnd: PERIOD_END };
    },
    listCustomerSubscriptions: async () => angelegt,
    retrievePaymentMethodType: async () => "card",
    createSetupCheckoutSession: async () => ({ url: "https://stripe.test/checkout" }),
  };
}

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function setup({ card = true, configOverride = {} } = {}) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  const s = store.load();
  ops.registerTenant(s, TENANT, { firstName: "Kunde", lastName: "P5", idpSubject: SUB });
  if (card) ops.setTenantStripe(s, TENANT, { customerId: "cus_p5", paymentMethodId: "pm_p5" });

  await accounts.upsertOnFirstLogin({ sub: SUB, email: "p5@kunde.de" });
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: 3600 });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const provisionSpy = [];
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit: () => {},
      config: withConfigNamespaces({ ...CONFIG, ...configOverride }),
      billing: fakeBilling(),
      accounts,
      provision: async (t) => {
        provisionSpy.push(t);
        return { ok: true, wert: { reason: "queued" } };
      },
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    accounts,
    provisionSpy,
    cookie: cookieFor(sessionId),
    close: () => new Promise((r) => server.close(r)),
  };
}

const subscribe = (s, plan) =>
  request("POST", `${s.base}/api/self-service/billing/subscribe`, { cookie: s.cookie, body: { plan } });

test("(1) suspended + Karte -> subscribe aktiviert voll: active + kyc=card + provision 1x", async () => {
  const s = await setup();
  try {
    const res = await subscribe(s, "starter");
    assert.equal(res.status, 200);
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "active", "PG-Account ueber accounts.setStatus aktiviert");
    const t = s.store.load().tenants.find((x) => x.id === TENANT);
    assert.equal(t.kycLevel, "card", "KYC auf CARD gehoben");
    assert.deepEqual(s.provisionSpy, [TENANT], "Provisioning genau 1x");
    assert.equal(
      ops.tenantActiveSubscriber(s.store.load(), TENANT, KYC_OUTBOUND_MIN),
      true,
      "aktiver, KYC-verifizierter Subscriber",
    );
  } finally {
    await s.close();
  }
});

test("(2) suspended -> GET /state 403 (kein Daten-Leak: kein calls/settings)", async () => {
  const s = await setup();
  try {
    const res = await request("GET", `${s.base}/api/self-service/state`, { cookie: s.cookie });
    assert.equal(res.status, 403);
    const body = JSON.parse(res.body);
    assert.equal("calls" in body, false, "kein calls-Leak");
    assert.equal("settings" in body, false, "kein settings-Leak");
  } finally {
    await s.close();
  }
});

test("(3) suspended + KEINE Karte -> subscribe 409 no_card, keine Aktivierung", async () => {
  const s = await setup({ card: false });
  try {
    const res = await subscribe(s, "starter");
    assert.equal(res.status, 409);
    assert.equal(JSON.parse(res.body).error, "no_card");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "suspended", "kein Status-Flip ohne Karte");
    assert.deepEqual(s.provisionSpy, [], "kein Provisioning ohne Karte");
  } finally {
    await s.close();
  }
});

test("(4) suspended -> POST /billing/setup-checkout 200 {url} (nicht 403)", async () => {
  const s = await setup();
  try {
    const res = await request("POST", `${s.base}/api/self-service/billing/setup-checkout`, {
      cookie: s.cookie,
    });
    assert.equal(res.status, 200);
    assert.equal(typeof JSON.parse(res.body).url, "string");
  } finally {
    await s.close();
  }
});

test("(5) suspended -> GET /billing/status 200 mit den Lifecycle-Flags (kein PII-Leak)", async () => {
  const s = await setup({ card: false });
  try {
    const res = await request("GET", `${s.base}/api/self-service/billing/status`, {
      cookie: s.cookie,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      hasCard: false,
      planSlug: null,
      status: "suspended",
      numberSetupFeeCents: EINRICHTUNG_RUFNUMMER_CENT,
      currency: "eur",
      statusLine: "Status being checked · No number · No minutes · Next: reload this page in a few minutes · Contact: kontakt@sundartha.com",
    }, "der Zahlungsstatus nennt Karte, Plan, Status, den Preis Einrichtung Rufnummer aus dem Katalog und die Statuszeile eines Kontos ohne Zustand in der Kopie, ohne Feld paymentEnabled");
  } finally {
    await s.close();
  }
});

test("(6) closed -> subscribe 403 (pending-mw Hard-Block, kein Reaktivieren)", async () => {
  const s = await setup();
  try {
    await s.accounts.setStatus(TENANT, "closed");
    const res = await subscribe(s, "starter");
    assert.equal(res.status, 403);
    assert.deepEqual(s.provisionSpy, [], "geschlossener Tenant provisioniert nie");
  } finally {
    await s.close();
  }
});

test("(7) idempotent: zweiter subscribe -> 409 already_subscribed, provision bleibt bei 1", async () => {
  const s = await setup();
  try {
    assert.equal((await subscribe(s, "starter")).status, 200);
    const second = await subscribe(s, "business");
    assert.equal(second.status, 409);
    assert.equal(JSON.parse(second.body).error, "already_subscribed");
    assert.deepEqual(s.provisionSpy, [TENANT], "kein zweites Provisioning (Invariante 4)");
  } finally {
    await s.close();
  }
});

test("(8) numberSetupFeeCents/currency drift-frei zwischen /state und /billing/status", async () => {
  const s = await setup();
  try {
    assert.equal((await subscribe(s, "starter")).status, 200);
    const stateRes = await request("GET", `${s.base}/api/self-service/state`, { cookie: s.cookie });
    const state = JSON.parse(stateRes.body);
    assert.equal(state.numberSetupFeeCents, EINRICHTUNG_RUFNUMMER_CENT, "der Zustand nennt den Preis Einrichtung Rufnummer aus dem Katalog");
    assert.equal(state.currency, "eur");
  } finally {
    await s.close();
  }
});

test("(9) numberSetupFeeCents ist auch mit tenant.country FR der Preis Einrichtung Rufnummer aus dem Katalog", async () => {
  const s = await setup({ card: false });
  try {
    const state = s.store.load();
    ops.setTenantGeo(state, TENANT, { country: "FR" });
    const res = await request("GET", `${s.base}/api/self-service/billing/status`, { cookie: s.cookie });
    assert.equal(JSON.parse(res.body).numberSetupFeeCents, EINRICHTUNG_RUFNUMMER_CENT, "der Preis Einrichtung Rufnummer hängt nicht vom Land ab");
  } finally {
    await s.close();
  }
});
