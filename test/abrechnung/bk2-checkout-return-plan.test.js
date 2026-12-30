import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";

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
const PROFILSCHLUESSEL_STARTER = Object.keys(planProfileFor("starter")).length;
const PROVISIONING_GRUND = "queued";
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
  minutenJeTarif: KONTINGENT_JE_TARIF,
  stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
  stripeCustomerRetryDelayMs: 0,
};

function fakeBilling(spy = {}, checkoutOutcome = {}, { stripeAbos = [stripeAbo()], stripeNichtErreichbar = false, kaufSitzung = "complete" } = {}) {
  return {
    getCheckoutSessionResult: async () => ({ customerId: CUSTOMER, paymentMethodId: "pm_b" }),
    getSubscriptionCheckoutResult: async (sessionId) => {
      spy.resultSessionId = sessionId;
      return { ...CHECKOUT_OUTCOME, ...checkoutOutcome };
    },
    retrieveCheckoutSession: async () => ({
      status: kaufSitzung,
      customerId: checkoutOutcome.customerId ?? CUSTOMER,
      metadata: {},
    }),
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
  };
}

async function setup({
  subscribed = false,
  cardOnFile = false,
  checkoutOutcome = {},
  stripeAbos,
  stripeNichtErreichbar,
  kaufSitzung,
} = {}) {
  const { store, runner } = await makePgTestStore();

  const billingSpy = { kundenAbfragen: [] };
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
    config: withConfigNamespaces(CONFIG),
    billing: fakeBilling(billingSpy, checkoutOutcome, { stripeAbos, stripeNichtErreichbar, kaufSitzung }),
    provision: async (t) => {
      provisionSpy.push(t);
      return { ok: true, wert: { reason: PROVISIONING_GRUND } };
    },
  });
  await store.setTenantStripe(TENANT, {
    customerId: CUSTOMER,
    ...(cardOnFile ? { paymentMethodId: "pm_old" } : {}),
  });
  if (subscribed) {
    await store.setTenantSubscription(TENANT, {
      subscriptionId: "sub_old",
      planSlug: "starter",
      currentPeriodEnd: PERIOD_END,
    });
  }
  return { ...app, store, billingSpy, provisionSpy, auditCalls };
}

const billingReturn = (s, query) =>
  request("GET", `${s.base}/api/self-service/billing/return?${query}`, { cookie: s.cookie });

test("(4) return ?plan=starter -> 302 sub=ok, Abo aus dem Abgleich bei Stripe aktiviert (KEIN zweiter Geld-Call)", async () => {
  const s = await setup();
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(ret.status, 302);
    fuehrtAuf(ret.location, mitTarif(ZIEL.FERTIG, "starter"), "Redirect ins Abo-gebucht-Ziel");
    assert.deepEqual(s.billingSpy.kundenAbfragen, [CUSTOMER], "liest die Abo-Liste des eigenen Kunden bei Stripe");
    assert.equal("subParams" in s.billingSpy, false, "kein zweiter Geld-Call (createSubscription)");
    const t = (await s.store.aboGelesen(TENANT)).felder;
    assert.equal(t.stripeSubscriptionId, "sub_new", "Abo persistiert");
    assert.equal(t.stripePlanSlug, "starter", "Tarif aus dem Abo bei Stripe gebucht");
    assert.equal((await s.store.tenantSubscription(TENANT)).zustand, "aktiv", "Kopie hat den Zustand aktiv");
    assert.equal(t.kycLevel, "card", "KYC auf CARD gehoben");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "active", "Tenant ueber accounts.setStatus aktiviert");
    assert.deepEqual(s.provisionSpy, [TENANT], "Provisioning genau 1x");
  } finally {
    await s.close();
  }
});

test("(11) return ?plan=starter mit fremder Session: es zaehlt nur das Abo des eigenen Kunden bei Stripe, ohne Abo dort -> sub=failed, nichts persistiert (R4)", async () => {
  const s = await setup({ checkoutOutcome: { customerId: "cus_fremd" }, stripeAbos: [] });
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet nach dem Abgleich weiter");
    fuehrtAuf(ret.location, mitTarif(ZIEL.FEHLGESCHLAGEN, "starter"), "ohne Abo des eigenen Kunden bei Stripe kein Erfolg");
    assert.deepEqual(s.billingSpy.kundenAbfragen, [CUSTOMER], "Hermes fragt nur nach dem eigenen Kunden");
    const t = (await s.store.aboGelesen(TENANT)).felder;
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
    fuehrtAuf(ret.location, mitTarif(ZIEL.FERTIG, "business"), "das Abo bei Stripe ist aktiv");
    const t = (await s.store.aboGelesen(TENANT)).felder;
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
    fuehrtAuf(first.location, mitTarif(ZIEL.FERTIG, "starter"), "erste Rueckkehr");
    const nachErster = (await s.store.tenantSubscription(TENANT));
    assert.equal(nachErster.zustand, "aktiv", "die erste Rueckkehr gleicht die Kopie auf aktiv ab");
    const second = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(second.status, 302);
    fuehrtAuf(second.location, mitTarif(ZIEL.FERTIG, "starter"), "Doppel-Redirect idempotent-erfolgreich");
    assert.deepEqual((await s.store.tenantSubscription(TENANT)), nachErster, "Kopie bleibt nach der zweiten Rueckkehr feldgleich");
  } finally {
    await s.close();
  }
});

test("(15) return ?plan=business bei bereits (starter-)aboniertem Tenant, Stripe liefert zwei laufende Abos (Cross-Plan-Race) -> 302 sub=pending, KEIN falscher Erfolg, altes Abo unveraendert, kein Provisioning", async () => {
  const s = await setup({
    subscribed: true,
    stripeAbos: [stripeAbo({ id: "sub_old" }), stripeAbo({ id: "sub_business_real", preis: "price_business" })],
  });
  try {
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=business`);
    assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet nach dem Abgleich weiter");
    fuehrtAuf(
      ret.location,
      mitTarif(ZIEL.GLEICH, "business"),
      "zwei laufende Abos sind NIE ein Erfolg (kein falsches sub=ok) und NIE eine Aufforderung zum dritten Kauf",
    );
    assert.deepEqual(s.provisionSpy, [], "kein Provisioning der verwaisten Subscription");
    const t = (await s.store.aboGelesen(TENANT)).felder;
    assert.equal(t.stripeSubscriptionId, "sub_old", "das bestehende (starter-)Abo bleibt unveraendert");
    assert.equal(t.stripePlanSlug, "starter", "kein stiller Plan-Wechsel auf business");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "suspended", "keine Aktivierung ueber die verwaiste Subscription");
  } finally {
    await s.close();
  }
});

const auditDetail = (s, event) => s.auditCalls.filter((c) => c.event === event).map((c) => c.detail);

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

async function aboRueckkehrScheitert({ setupOptionen = {}, vorbereiten = () => {}, outcome, ziel }) {
  const s = await setup(setupOptionen);
  try {
    await vorbereiten(s);
    const ret = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
    assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet ohne Absturz weiter");
    fuehrtAuf(ret.location, mitTarif(ziel, "starter"), "ein nicht aktiver Abgleich fuehrt nie auf den Erfolgsweg");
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

test("(33) return ?plan=starter, Stripe antwortet mit 500 -> sub=pending, Audit outcome=stripe_error ohne Profil und Provisioning", async (t) => {
  t.mock.method(console, "error", () => {});
  await aboRueckkehrScheitert({ setupOptionen: { stripeNichtErreichbar: true }, outcome: "stripe_error", ziel: ZIEL.GLEICH });
});

test("(34) return ?plan=starter, Mandant ohne Stripe-Kunde -> sub=failed, Audit outcome=stripe_error ohne Profil und Provisioning", () =>
  aboRueckkehrScheitert({
    vorbereiten: (s) => s.store.setTenantStripe(TENANT, { customerId: null }),
    outcome: "stripe_error",
    ziel: ZIEL.FEHLGESCHLAGEN,
  }));

const ZIEL_JE_KAUFSITZUNG = [
  ["complete", ZIEL.GLEICH],
  ["open", ZIEL.FEHLGESCHLAGEN],
];

for (const [kaufSitzung, ziel] of ZIEL_JE_KAUFSITZUNG) {
  test(`(35) return ?plan=starter, Stripe liefert keine Abos (weiss nicht), Kaufsitzung ${kaufSitzung} -> ${ziel}, Audit outcome=weiss_nicht ohne Profil und Provisioning`, async (t) => {
    t.mock.method(console, "error", () => {});
    await aboRueckkehrScheitert({ setupOptionen: { stripeAbos: [], kaufSitzung }, outcome: "weiss_nicht", ziel });
  });
}

for (const [kaufSitzung, ziel] of ZIEL_JE_KAUFSITZUNG) {
  test(`(36) return ?plan=starter, Kopie ohne Abo-Kennung, Stripe liefert nur ein beendetes fremdes Abo, Kaufsitzung ${kaufSitzung} -> ${ziel}, Audit outcome=weiss_nicht, Kopie nicht beendet, keine Sperre`, async (t) => {
    t.mock.method(console, "error", () => {});
    const s = await setup({ stripeAbos: [stripeAbo({ id: "sub_beendet", status: "canceled" })], kaufSitzung });
    try {
      const statusVorher = (await s.accounts.resolve(SUB)).status;
      const ret = await billingReturn(s, `session_id=${SESSION}&plan=starter`);
      assert.equal(ret.status, 302, "die Rueckkehr mit Tarif leitet ohne Absturz weiter");
      fuehrtAuf(ret.location, mitTarif(ziel, "starter"), "bei einem beendeten Abo ohne passende Kennung entscheidet, ob der Kauf abgeschlossen ist");
      assert.deepEqual(
        auditDetail(s, "self_service_subscribe"),
        [`tenant=${TENANT} plan=starter outcome=weiss_nicht`],
        "das Audit meldet einen unklaren Abo-Zustand, keinen Stripe-Ausfall",
      );
      assert.deepEqual(s.provisionSpy, [], "kein Provisioning");
      const kopie = (await s.store.tenantSubscription(TENANT));
      assert.equal(kopie.subscriptionId ?? null, null, "die Kopie bekommt keine fremde Abo-Kennung");
      assert.notEqual(kopie.zustand, "beendet", "die Kopie wird nicht als beendet gespeichert");
      assert.equal((await s.accounts.resolve(SUB)).status, statusVorher, "der Mandant wird nicht gesperrt");
    } finally {
      await s.close();
    }
  });
}
