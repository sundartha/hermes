import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import * as ops from "../../src/store/state-ops.js";
import { CustomerMissingError } from "../../src/billing/errors.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";

const SECRET = "bk2-checkout-secret-0123456789";
const SUB = "sub-bk2";
const TENANT = "t_sub-bk2";
const CUSTOMER = "cus_b";
const SESSION = "cs_b";
const PERIOD_END = 1893456000;
const PERIOD_START = 1890864000;
const CHECKOUT_OUTCOME = Object.freeze({
  customerId: CUSTOMER,
  paymentMethodId: "pm_b",
  subscriptionId: "sub_new",
  currentPeriodStart: PERIOD_START,
  currentPeriodEnd: PERIOD_END,
  planSlug: "starter",
});
const PROFILSCHLUESSEL_STARTER = 8;
const PROVISIONING_GRUND = "queued";
const PORTAL_URL = "https://billing.stripe.test/p/session_bk2";
const KARTE_AUS_DEM_ABO = Object.freeze({ id: "pm_b", object: "payment_method", type: "card" });

function stripeAbo({ id = "sub_new", status = "active", preis = "price_starter" } = {}) {
  return {
    id,
    object: "subscription",
    customer: CUSTOMER,
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: KARTE_AUS_DEM_ABO,
    items: {
      object: "list",
      data: [{ id: `si_${id}`, price: { id: preis }, current_period_start: PERIOD_START, current_period_end: PERIOD_END }],
    },
  };
}

const CONFIG = {
  paymentEnabled: true,
  publicUrl: "https://test.local",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
  stripeCustomerRetryDelayMs: 0,
};

function fakeBilling(spy = {}, checkoutOutcome = {}, { staleCustomerHeal = false, stripeAbos = [stripeAbo()], stripeNichtErreichbar = false } = {}) {
  let subCheckoutCallCount = 0;
  return {
    createCustomer: async () => ({ customerId: "cus_fresh" }),
    createSetupCheckoutSession: async (p) => {
      spy.setupParams = p;
      spy.successUrl = p.successUrl;
      return { url: "https://stripe.test/c/cs_b", sessionId: SESSION };
    },
    createSubscriptionCheckoutSession: async (p) => {
      subCheckoutCallCount += 1;
      spy.subCheckoutParams = p;
      spy.successUrl = p.successUrl;
      if (staleCustomerHeal && subCheckoutCallCount === 1) {
        throw new CustomerMissingError(
          "Stripe createSubscriptionCheckoutSession fehlgeschlagen: HTTP 400 resource_missing",
        );
      }
      return { url: "https://stripe.test/c/cs_b", sessionId: SESSION };
    },
    getCheckoutSessionResult: async () => ({ customerId: CUSTOMER, paymentMethodId: "pm_b" }),
    getSubscriptionCheckoutResult: async (sessionId) => {
      spy.resultSessionId = sessionId;
      return { ...CHECKOUT_OUTCOME, ...checkoutOutcome };
    },
    createSubscription: async (p) => {
      spy.subParams = p;
      return { subscriptionId: "sub_new", currentPeriodEnd: PERIOD_END };
    },
    listCustomerSubscriptions: async (customerId) => {
      spy.kundenAbfragen.push(customerId);
      if (stripeNichtErreichbar) throw new Error("Stripe HTTP 500");
      return stripeAbos;
    },
    retrievePaymentMethodType: async () => "card",
    createPortalSession: async (p) => {
      spy.portalAufrufe.push(p);
      return { url: PORTAL_URL };
    },
  };
}

async function setup({
  subscribed = false,
  cardOnFile = false,
  configPatch = {},
  checkoutOutcome = {},
  staleCustomerHeal = false,
  stripeAbos,
  stripeNichtErreichbar,
} = {}) {
  const { store, runner } = await makePgTestStore();

  const s = store.load();
  ops.registerTenant(s, TENANT, { firstName: "Kunde", lastName: "BK2", idpSubject: SUB });
  ops.setTenantStripe(s, TENANT, {
    customerId: CUSTOMER,
    ...(cardOnFile ? { paymentMethodId: "pm_old" } : {}),
  });
  if (subscribed) {
    ops.setTenantSubscription(s, TENANT, {
      subscriptionId: "sub_old",
      planSlug: "starter",
      currentPeriodEnd: PERIOD_END,
    });
  }

  const billingSpy = { kundenAbfragen: [], portalAufrufe: [] };
  const provisionSpy = [];
  const auditCalls = [];
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: SECRET,
    sub: SUB,
    tenantId: TENANT,
    email: "bk2@kunde.de",
    audit: (event, _req, detail) => auditCalls.push({ event, detail }),
    config: withConfigNamespaces({ ...CONFIG, ...configPatch }),
    billing: fakeBilling(billingSpy, checkoutOutcome, { staleCustomerHeal, stripeAbos, stripeNichtErreichbar }),
    provision: async (t) => {
      provisionSpy.push(t);
      return { ok: true, wert: { reason: PROVISIONING_GRUND } };
    },
  });
  return { ...app, store, billingSpy, provisionSpy, auditCalls };
}

const setupCheckout = (s, plan) =>
  request("POST", `${s.base}/api/self-service/billing/setup-checkout`, {
    cookie: s.cookie,
    body: { plan },
  });
const billingReturn = (s, query) =>
  request("GET", `${s.base}/api/self-service/billing/return?${query}`, { cookie: s.cookie });

test("(1) setup-checkout {plan:starter} -> subscription-Mode-Session, successUrl traegt &plan=starter", async () => {
  const s = await setup();
  try {
    const res = await setupCheckout(s, "starter");
    assert.equal(res.status, 200);
    assert.equal(s.billingSpy.successUrl.includes("&plan=starter"), true);
    assert.equal(s.billingSpy.subCheckoutParams.priceId, "price_starter");
    assert.equal(s.billingSpy.subCheckoutParams.planSlug, "starter");
    assert.equal("setupParams" in s.billingSpy, false, "KEIN setup-Mode bei getragenem Plan");
  } finally {
    await s.close();
  }
});

test("(2) setup-checkout ohne Plan -> successUrl OHNE &plan= (byte-identisch zum Bestand)", async () => {
  const s = await setup();
  try {
    const res = await setupCheckout(s);
    assert.equal(res.status, 200);
    assert.equal(s.billingSpy.successUrl.includes("&plan="), false, "kein Plan-Anhang");
  } finally {
    await s.close();
  }
});

test("(3) setup-checkout {plan:gold} (unbekannt) -> kein &plan= (Muell verworfen)", async () => {
  const s = await setup();
  try {
    await setupCheckout(s, "gold");
    assert.equal(s.billingSpy.successUrl.includes("&plan="), false, "unbekannter Slug verworfen");
  } finally {
    await s.close();
  }
});

test("(4) return ?plan=starter -> 302 sub=ok, Abo aus dem Abgleich bei Stripe aktiviert (KEIN zweiter Geld-Call)", async () => {
  const s = await setup();
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(ret.status, 302);
    assert.equal(ret.location, "/app?sub=ok", "Redirect ins Abo-gebucht-Ziel");
    assert.deepEqual(s.billingSpy.kundenAbfragen, [CUSTOMER], "liest die Abo-Liste des eigenen Kunden bei Stripe");
    assert.equal("subParams" in s.billingSpy, false, "kein zweiter Geld-Call (createSubscription)");
    const t = s.store.load().tenants.find((x) => x.id === TENANT);
    assert.equal(t.stripeSubscriptionId, "sub_new", "Abo persistiert");
    assert.equal(t.stripePlanSlug, "starter", "Tarif aus dem Abo bei Stripe gebucht");
    assert.equal(s.store.tenantSubscription(TENANT).zustand, "aktiv", "Kopie hat den Zustand aktiv");
    assert.equal(t.kycLevel, "card", "KYC auf CARD gehoben");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "active", "Tenant ueber accounts.setStatus aktiviert");
    assert.deepEqual(s.provisionSpy, [TENANT], "Provisioning genau 1x");
  } finally {
    await s.close();
  }
});

test("(5) return ohne Plan -> 302 card=ok, KEIN subscribe (Regressions-Guard)", async () => {
  const s = await setup();
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}`);
    assert.equal(ret.status, 302);
    assert.equal(ret.location, "/app?card=ok", "reiner Karten-Flow");
    assert.equal("subParams" in s.billingSpy, false, "createSubscription nicht gerufen");
    assert.deepEqual(s.provisionSpy, [], "kein Provisioning ohne getragenen Plan");
  } finally {
    await s.close();
  }
});

test("(6) return ?plan=gold (unbekannt) -> 302 card=ok, kein subscribe (Muell verworfen)", async () => {
  const s = await setup();
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=gold`);
    assert.equal(ret.status, 302);
    assert.equal(ret.location, "/app?card=ok", "unbekannter Slug -> reiner Karten-Flow");
    assert.equal("subParams" in s.billingSpy, false, "kein Subscribe mit Muell");
  } finally {
    await s.close();
  }
});

test("(9) setup-checkout {plan:starter} ohne Price-Konfig -> 500 plan_unconfigured VOR jedem Stripe-Call", async () => {
  const s = await setup({ configPatch: { stripeStarterPriceId: "" } });
  try {
    const res = await setupCheckout(s, "starter");
    assert.equal(res.status, 500);
    assert.equal(JSON.parse(res.body).error, "plan_unconfigured");
    assert.equal("subCheckoutParams" in s.billingSpy, false);
    assert.equal("setupParams" in s.billingSpy, false);
  } finally {
    await s.close();
  }
});

test("(10) setup-checkout {plan:starter} bei bestehendem Abo -> Kundenportal statt Session (kein zweites Stripe-Abo)", async () => {
  const s = await setup({ subscribed: true });
  try {
    const res = await setupCheckout(s, "starter");
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { url: PORTAL_URL }, "laufendes Abo -> URL des Stripe-Kundenportals");
    const [portalAufruf] = s.billingSpy.portalAufrufe;
    assert.equal(portalAufruf?.customerId, CUSTOMER, "Portal fuer den eigenen Stripe-Kunden");
    assert.equal("subCheckoutParams" in s.billingSpy, false);
  } finally {
    await s.close();
  }
});

test("(11) return ?plan=starter mit fremder Session: es zaehlt nur das Abo des eigenen Kunden bei Stripe, ohne Abo dort -> sub=failed, nichts persistiert (R4)", async () => {
  const s = await setup({ checkoutOutcome: { customerId: "cus_fremd" }, stripeAbos: [] });
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet nach dem Abgleich weiter");
    assert.equal(ret.location, "/app?sub=failed", "ohne Abo des eigenen Kunden bei Stripe kein Erfolg");
    assert.deepEqual(s.billingSpy.kundenAbfragen, [CUSTOMER], "Hermes fragt nur nach dem eigenen Kunden");
    const t = s.store.load().tenants.find((x) => x.id === TENANT);
    assert.equal(t.stripeSubscriptionId ?? null, null, "kein Abo persistiert");
    assert.equal(t.stripePaymentMethodId ?? null, null, "keine Karte gebunden");
    assert.deepEqual(s.provisionSpy, [], "kein Provisioning");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "suspended", "keine Aktivierung");
  } finally {
    await s.close();
  }
});

test("(12) return ?plan=business, bei Stripe laeuft ein starter-Abo (Plan-Tamper) -> es gilt der Tarif von Stripe, kein teureres Kontingent", async () => {
  const s = await setup();
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=business`);
    assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet nach dem Abgleich weiter");
    assert.equal(ret.location, "/app?sub=ok", "das Abo bei Stripe ist aktiv");
    const t = s.store.load().tenants.find((x) => x.id === TENANT);
    assert.equal(t.stripeSubscriptionId, "sub_new");
    assert.equal(t.stripePlanSlug, "starter", "der Tarif kommt von Stripe, nicht aus dem Parameter plan");
  } finally {
    await s.close();
  }
});

test("(13) doppelter return derselben Session -> beide sub=ok, die zweite Rueckkehr aendert die Kopie nicht mehr", async () => {
  const s = await setup();
  try {
    const first = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(first.location, "/app?sub=ok");
    const nachErster = s.store.tenantSubscription(TENANT);
    assert.equal(nachErster.zustand, "aktiv", "die erste Rueckkehr gleicht die Kopie auf aktiv ab");
    const second = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(second.status, 302);
    assert.equal(second.location, "/app?sub=ok", "Doppel-Redirect idempotent-erfolgreich");
    assert.deepEqual(s.store.tenantSubscription(TENANT), nachErster, "Kopie bleibt nach der zweiten Rueckkehr feldgleich");
  } finally {
    await s.close();
  }
});

test("(14) TOCTOU-Regression: zwei setup-checkout-Aufrufe (Doppelklick/zwei Tabs, VOR jeder abgeschlossenen Session) erhalten DENSELBEN Idempotency-Key", async () => {
  const s = await setup();
  try {
    const first = await setupCheckout(s, "starter");
    assert.equal(first.status, 200);
    const firstKey = s.billingSpy.subCheckoutParams.idempotencyKey;
    assert.ok(firstKey, "Idempotency-Key wird gesetzt");

    const second = await setupCheckout(s, "starter");
    assert.equal(second.status, 200, "der Vor-Check erlaubt beide Aufrufe (das ist die Luecke)");
    const secondKey = s.billingSpy.subCheckoutParams.idempotencyKey;
    assert.equal(secondKey, firstKey, "gleicher Tenant+Plan -> gleicher Key, Stripe dedupt die zweite Session");
  } finally {
    await s.close();
  }
});

test("(15) return ?plan=business bei bereits (starter-)aboniertem Tenant, Stripe liefert zwei laufende Abos (Cross-Plan-Race) -> 302 sub=failed, KEIN falscher Erfolg, altes Abo unveraendert, kein Provisioning", async () => {
  const s = await setup({
    subscribed: true,
    stripeAbos: [stripeAbo({ id: "sub_old" }), stripeAbo({ id: "sub_business_real", preis: "price_business" })],
  });
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=business`);
    assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet nach dem Abgleich weiter");
    assert.equal(
      ret.location,
      "/app?sub=failed",
      "zwei laufende Abos sind NIE ein Erfolg (kein falsches sub=ok)",
    );
    assert.deepEqual(s.provisionSpy, [], "kein Provisioning der verwaisten Subscription");
    const t = s.store.load().tenants.find((x) => x.id === TENANT);
    assert.equal(t.stripeSubscriptionId, "sub_old", "das bestehende (starter-)Abo bleibt unveraendert");
    assert.equal(t.stripePlanSlug, "starter", "kein stiller Plan-Wechsel auf business");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "suspended", "keine Aktivierung ueber die verwaiste Subscription");
  } finally {
    await s.close();
  }
});

test("(17) setup-checkout {plan:starter} bei stale Stripe-Customer (resource_missing) -> Self-Heal: 200 + url, frischer Customer persistiert, Audit stripe_customer_self_heal", async () => {
  const s = await setup({ staleCustomerHeal: true });
  try {
    const res = await setupCheckout(s, "starter");
    assert.equal(res.status, 200, "Self-Heal liefert die Checkout-URL statt 502");
    assert.equal(JSON.parse(res.body).url, "https://stripe.test/c/cs_b");
    const t = s.store.load().tenants.find((x) => x.id === TENANT);
    assert.equal(t.stripeCustomerId, "cus_fresh", "stale Customer verworfen, frischer persistiert");
    assert.ok(
      s.auditCalls.some((c) => c.event === "stripe_customer_self_heal" && c.detail === `tenant=${TENANT}`),
      "alarmierbarer Audit-Event fuer den Heal",
    );
  } finally {
    await s.close();
  }
});

const auditDetail = (s, event) => s.auditCalls.filter((c) => c.event === event).map((c) => c.detail);

test("(18) setup-checkout ohne oeffentliche URL -> 500 server_unconfigured VOR jedem Stripe-Call", async () => {
  const s = await setup({ configPatch: { publicUrl: "" } });
  try {
    const res = await setupCheckout(s, "starter");
    assert.equal(res.status, 500);
    assert.equal(JSON.parse(res.body).error, "server_unconfigured");
    assert.equal("subCheckoutParams" in s.billingSpy, false);
    assert.equal("setupParams" in s.billingSpy, false);
  } finally {
    await s.close();
  }
});

test("(19) setup-checkout mit Plan -> Audit nennt Tenant, Plan und Modus, kein Heal-Audit", async () => {
  const s = await setup();
  try {
    await setupCheckout(s, "starter");
    assert.deepEqual(auditDetail(s, "self_service_setup_checkout"), [
      `tenant=${TENANT} plan=starter mode=subscription`,
    ]);
    assert.deepEqual(auditDetail(s, "stripe_customer_self_heal"), []);
  } finally {
    await s.close();
  }
});

test("(20) setup-checkout ohne Plan -> Audit nennt nur den Tenant", async () => {
  const s = await setup();
  try {
    await setupCheckout(s);
    assert.deepEqual(auditDetail(s, "self_service_setup_checkout"), [`tenant=${TENANT}`]);
  } finally {
    await s.close();
  }
});

async function weistSessionIdAb(query) {
  const s = await setup();
  try {
    const ret = await billingReturn(s, query);
    assert.equal(ret.status, 400);
    assert.equal(JSON.parse(ret.body).error, "session_id_required", "error ist die Kennung session_id_required");
    assert.equal("resultSessionId" in s.billingSpy, false);
  } finally {
    await s.close();
  }
}

test("(21) return ohne session_id -> 400 mit Pflicht-Hinweis, nichts gebunden", () =>
  weistSessionIdAb("plan=starter"));

test("(22) return mit doppelter session_id (Array statt Text) -> 400, Stripe wird nicht gefragt", () =>
  weistSessionIdAb(`session_id=${SESSION}&session_id=cs_zweite&plan=starter`));

test("(23) return ohne Plan mit fremder Karten-Session -> 403 customer_mismatch, Audit nur mit Tenant", async () => {
  const s = await setup();
  try {
    ops.setTenantStripe(s.store.load(), TENANT, { customerId: "cus_anderer" });
    const ret = await billingReturn(s, `session_id=${SESSION}`);
    assert.equal(ret.status, 403);
    assert.equal(JSON.parse(ret.body).error, "customer_mismatch", "error ist die Kennung customer_mismatch");
    assert.deepEqual(auditDetail(s, "self_service_card_mismatch"), [`tenant=${TENANT}`]);
    assert.deepEqual(auditDetail(s, "self_service_card_saved"), []);
    const { tenants } = s.store.load();
    const t = tenants.find((x) => x.id === TENANT);
    assert.equal(t.stripePaymentMethodId ?? null, null, "keine Karte gebunden");
  } finally {
    await s.close();
  }
});

test("(27) erfolgreiche Abo-Rueckkehr -> Audit self_service_subscribe nennt Plan, Ergebnis, Profil und Provisioning", async () => {
  const s = await setup();
  try {
    await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    const [detail, ...rest] = auditDetail(s, "self_service_subscribe");
    assert.equal(rest.length, 0);
    assert.ok(detail.startsWith(`tenant=${TENANT} plan=starter outcome=ok `), detail);
    assert.equal(
      detail,
      `tenant=${TENANT} plan=starter outcome=ok profile=ok:${PROFILSCHLUESSEL_STARTER} provision=${PROVISIONING_GRUND}`,
      "Profil und Provisioning im Audit sind die Werte der tatsaechlichen Aktivierung",
    );
  } finally {
    await s.close();
  }
});

test("(29) return mit leerer session_id -> 400 mit Pflicht-Hinweis, Stripe wird nicht gefragt", async () => {
  const s = await setup();
  try {
    const ret = await billingReturn(s, "session_id=");
    assert.equal(ret.status, 400);
    assert.equal(JSON.parse(ret.body).error, "session_id_required", "error ist die Kennung session_id_required");
    assert.equal("resultSessionId" in s.billingSpy, false);
    assert.deepEqual(s.provisionSpy, []);
  } finally {
    await s.close();
  }
});

async function bleibtBeiKartenFlow(query) {
  const s = await setup();
  try {
    const ret = await billingReturn(s, query);
    assert.equal(ret.status, 302);
    assert.equal(ret.location, "/app?card=ok");
    assert.equal("subParams" in s.billingSpy, false);
    assert.deepEqual(s.provisionSpy, []);
  } finally {
    await s.close();
  }
}

test("(30) return mit doppeltem plan (Array statt Text) -> reiner Karten-Flow, kein Abo", () =>
  bleibtBeiKartenFlow(`session_id=${SESSION}&plan=starter&plan=business`));

test("(31) return mit verschachteltem plan (Objekt statt Text) -> reiner Karten-Flow, kein Abo", () =>
  bleibtBeiKartenFlow(`session_id=${SESSION}&plan[x]=starter`));

test("(32) return ohne session_id -> 400 ohne Fehlermeldung im Betriebslog", async (t) => {
  const fehlerLog = t.mock.method(console, "error", () => {});
  const s = await setup();
  try {
    const ret = await billingReturn(s, "plan=starter");
    assert.equal(ret.status, 400);
    assert.equal(fehlerLog.mock.callCount(), 0);
  } finally {
    await s.close();
  }
});

test("(32) setup-checkout mit plan als Zahl, Array oder Objekt -> reiner Karten-Checkout ohne &plan=", async () => {
  for (const plan of [7, ["starter"], { slug: "starter" }]) {
    const s = await setup();
    try {
      const res = await setupCheckout(s, plan);
      assert.equal(res.status, 200);
      assert.equal(s.billingSpy.successUrl.includes("&plan="), false);
      assert.equal("subCheckoutParams" in s.billingSpy, false);
    } finally {
      await s.close();
    }
  }
});

async function aboRueckkehrScheitert({ setupOptionen = {}, vorbereiten = () => {}, outcome }) {
  const s = await setup(setupOptionen);
  try {
    vorbereiten(s);
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet ohne Absturz weiter");
    assert.equal(ret.location, "/app?sub=failed", "ein nicht aktiver Abgleich fuehrt auf den Fehlschlag-Weg");
    assert.deepEqual(
      auditDetail(s, "self_service_subscribe"),
      [`tenant=${TENANT} plan=starter outcome=${outcome}`],
      "genau ein Audit ohne Profil und Provisioning",
    );
    assert.deepEqual(s.provisionSpy, [], "kein Provisioning");
  } finally {
    await s.close();
  }
}

test("(33) return ?plan=starter, Stripe antwortet mit 500 -> sub=failed, Audit outcome=stripe_error ohne Profil und Provisioning", async (t) => {
  t.mock.method(console, "error", () => {});
  await aboRueckkehrScheitert({ setupOptionen: { stripeNichtErreichbar: true }, outcome: "stripe_error" });
});

test("(34) return ?plan=starter, Mandant ohne Stripe-Kunde -> sub=failed, Audit outcome=stripe_error ohne Profil und Provisioning", () =>
  aboRueckkehrScheitert({
    vorbereiten: (s) => ops.setTenantStripe(s.store.load(), TENANT, { customerId: null }),
    outcome: "stripe_error",
  }));

test("(35) return ?plan=starter, Stripe liefert keine Abos (weiss nicht) -> sub=failed, Audit outcome=weiss_nicht ohne Profil und Provisioning", async (t) => {
  t.mock.method(console, "error", () => {});
  await aboRueckkehrScheitert({ setupOptionen: { stripeAbos: [] }, outcome: "weiss_nicht" });
});

test("(36) return ?plan=starter, Kopie ohne Abo-Kennung, Stripe liefert nur ein beendetes fremdes Abo -> sub=failed, Audit outcome=weiss_nicht, Kopie nicht beendet, keine Sperre", async (t) => {
  t.mock.method(console, "error", () => {});
  const s = await setup({ stripeAbos: [stripeAbo({ id: "sub_beendet", status: "canceled" })] });
  try {
    const statusVorher = (await s.accounts.resolve(SUB)).status;
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet ohne Absturz weiter");
    assert.equal(ret.location, "/app?sub=failed", "ein beendetes Abo ohne passende Kennung fuehrt auf den Fehlschlag-Weg");
    assert.deepEqual(
      auditDetail(s, "self_service_subscribe"),
      [`tenant=${TENANT} plan=starter outcome=weiss_nicht`],
      "das Audit meldet einen unklaren Abo-Zustand, keinen Stripe-Ausfall",
    );
    assert.deepEqual(s.provisionSpy, [], "kein Provisioning");
    const kopie = s.store.tenantSubscription(TENANT);
    assert.equal(kopie.subscriptionId ?? null, null, "die Kopie bekommt keine fremde Abo-Kennung");
    assert.notEqual(kopie.zustand, "beendet", "die Kopie wird nicht als beendet gespeichert");
    assert.equal((await s.accounts.resolve(SUB)).status, statusVorher, "der Mandant wird nicht gesperrt");
  } finally {
    await s.close();
  }
});
