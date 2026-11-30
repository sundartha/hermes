import assert from "node:assert/strict";
import { mock, test } from "node:test";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import * as ops from "../../src/store/state-ops.js";
import { speicherBereiche } from "../../src/store.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const SECRET = WEB_SITZUNGS_GEHEIMNIS;
const SUB = "sub-widerruf";
const TENANT = "t_sub-widerruf";
const CUSTOMER = "cus_w";
const JETZT = "2026-12-01T10:00:00.000Z";
const JETZT_MS = Date.parse(JETZT);
const STUNDE_MS = 3_600_000;
const VERSION = "widerruf-beginn-v1";
const CONFIG = {
  paymentEnabled: true,
  publicUrl: "https://test.local",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeCustomerRetryDelayMs: 0,
};

function fakeBilling(spy) {
  return {
    createSetupCheckoutSession: async (p) => {
      spy.setup.push(p);
      return { url: "https://stripe.test/c/setup", sessionId: "cs_setup" };
    },
    createSubscriptionCheckoutSession: async (p) => {
      spy.sessions.push(p);
      return { url: "https://stripe.test/c/sub", sessionId: "cs_sub" };
    },
  };
}

async function setup({ subscribed = false, configPatch = {}, vorherVorMs = null } = {}) {
  const { store, runner } = await makePgTestStore();
  const s = store.load();
  ops.registerTenant(s, TENANT, { firstName: "Kunde", lastName: "Widerruf", idpSubject: SUB });
  ops.setTenantStripe(s, TENANT, { customerId: CUSTOMER });
  if (subscribed)
    ops.setTenantSubscription(s, TENANT, { subscriptionId: "sub_old", planSlug: "starter", currentPeriodEnd: 1893456000 });
  if (vorherVorMs !== null) ops.widerrufBeginnErfassen(s, TENANT, { nowMs: JETZT_MS - vorherVorMs, version: VERSION });
  const spy = { sessions: [], setup: [] };
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: SECRET,
    sub: SUB,
    tenantId: TENANT,
    email: "widerruf@kunde.de",
    audit: () => {},
    config: withConfigNamespaces({ ...CONFIG, ...configPatch }),
    billing: fakeBilling(spy),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
  });
  return { ...app, store, spy, gespeichert: () => speicherBereiche(store).widerruf.tenantWiderrufBeginn(TENANT) };
}

function mitUhr(fn) {
  return async () => {
    mock.timers.enable({ apis: ["Date"], now: JETZT_MS });
    try {
      await fn();
    } finally {
      mock.timers.reset();
    }
  };
}

const checkout = (s, body) =>
  request("POST", `${s.base}/api/self-service/billing/setup-checkout`, { cookie: s.cookie, body });

test("Tarif ohne Zustimmung: 400 consent_required, keine Stripe-Session, nichts gespeichert", mitUhr(async () => {
  const s = await setup();
  try {
    const res = await checkout(s, { plan: "starter" });
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error, "consent_required");
    assert.equal(s.spy.sessions.length, 0);
    assert.equal(await s.gespeichert(), null);
  } finally {
    await s.close();
  }
}));

test("Tarif mit anderem Wert als dem Boolean true: 400 consent_required", mitUhr(async () => {
  const s = await setup();
  try {
    for (const wert of [false, "true", 1, null, [true], {}]) {
      const res = await checkout(s, { plan: "starter", widerrufBeginn: wert });
      assert.equal(res.status, 400, JSON.stringify(wert));
      assert.equal(JSON.parse(res.body).error, "consent_required");
    }
    assert.equal(s.spy.sessions.length, 0);
    assert.equal(await s.gespeichert(), null);
  } finally {
    await s.close();
  }
}));

test("Tarif mit Zustimmung: 200, Zeitpunkt der Serveruhr und Version am Mandanten, beides in der Stripe-Anfrage", mitUhr(async () => {
  const s = await setup();
  try {
    const res = await checkout(s, { plan: "starter", widerrufBeginn: true, widerrufBeginnAt: "2020-01-01T00:00:00.000Z" });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).url, "https://stripe.test/c/sub");
    const beginn = await s.gespeichert();
    assert.equal(beginn.version, VERSION);
    assert.equal(beginn.at, JETZT);
    const [session] = s.spy.sessions;
    assert.deepEqual(session.widerrufBeginn, beginn);
  } finally {
    await s.close();
  }
}));

test("Karten-Session ohne Tarif braucht keine Zustimmung und speichert keine", mitUhr(async () => {
  const s = await setup();
  try {
    const res = await checkout(s, {});
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).url, "https://stripe.test/c/setup");
    assert.equal(await s.gespeichert(), null);
    assert.equal(s.spy.sessions.length, 0);
  } finally {
    await s.close();
  }
}));

test("bestehendes Abo ohne Zustimmung: weiter 409 already_subscribed; fehlender Preis weiter 500 plan_unconfigured", mitUhr(async () => {
  const s = await setup({ subscribed: true });
  const t = await setup({ configPatch: { stripeStarterPriceId: "" } });
  try {
    const abo = await checkout(s, { plan: "starter" });
    assert.equal(abo.status, 409);
    assert.equal(JSON.parse(abo.body).error, "already_subscribed");
    const preis = await checkout(t, { plan: "starter" });
    assert.equal(preis.status, 500);
    assert.equal(JSON.parse(preis.body).error, "plan_unconfigured");
  } finally {
    await s.close();
    await t.close();
  }
}));

test("Zustimmung von vor 23 h: gleicher Zeitpunkt, gleicher Idempotenzschluessel bei jeder Anfrage", mitUhr(async () => {
  const s = await setup({ vorherVorMs: 23 * STUNDE_MS });
  try {
    const vorher = await s.gespeichert();
    const body = { plan: "starter", widerrufBeginn: true };
    assert.equal((await checkout(s, body)).status, 200);
    assert.equal((await checkout(s, body)).status, 200);
    const [erste, zweite] = s.spy.sessions;
    assert.equal(erste.idempotencyKey, zweite.idempotencyKey);
    assert.ok(erste.idempotencyKey.endsWith(`_${vorher.at}`));
    assert.deepEqual(erste.widerrufBeginn, vorher);
  } finally {
    await s.close();
  }
}));

test("Zustimmung von vor 25 h: 200 mit neuem Zeitpunkt und neuem Idempotenzschluessel", mitUhr(async () => {
  const s = await setup({ vorherVorMs: 25 * STUNDE_MS });
  try {
    const alt = await s.gespeichert();
    const res = await checkout(s, { plan: "starter", widerrufBeginn: true });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).url, "https://stripe.test/c/sub");
    const neu = await s.gespeichert();
    assert.notEqual(neu.at, alt.at);
    const [session] = s.spy.sessions;
    assert.deepEqual(session.widerrufBeginn, neu);
    assert.ok(session.idempotencyKey.endsWith(`_${neu.at}`));
    assert.equal(neu.at, JETZT);
  } finally {
    await s.close();
  }
}));
