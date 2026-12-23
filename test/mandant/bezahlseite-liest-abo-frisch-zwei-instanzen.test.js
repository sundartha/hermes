import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";

const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 500;
const PORTAL_URL = "https://billing.stripe.test/p/session/frisch";
const CHECKOUT_URL = "https://checkout.stripe.test/c/";
const PERIODENENDE = 1_896_134_400;
const WARTEN_AUF_ZWEITEN_MS = 500;
const ABO_LESEN = /^\s*SELECT\b[\s\S]*\babo_zustand\b[\s\S]*\bFROM\s+tenant\s+WHERE\s+id\s*=/i;
const KONFIG = withConfigNamespaces({
  publicUrl: "https://agent.bezahlseite-frisch.test",
  paymentCurrency: "eur",
  stripeStarterPriceId: "price_starter_frisch",
  stripeBusinessPriceId: "price_business_frisch",
  stripeNumberSetupPriceId: "price_einrichtung_frisch",
  stripeCustomerRetryDelayMs: 0,
  minutenJeTarif: KONTINGENT_JE_TARIF,
});

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await pgliteAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

async function kundeVorDemStart() {
  laufendeNummer += 1;
  const sub = `sub-bezahlseite-frisch-${laufendeNummer}`;
  const tenant = `t_${sub}`;
  await gemeinsam.query(
    `INSERT INTO tenant (id, status, idp_subject, owner_name, first_name, country, timezone)
     VALUES ($1, 'active', $2, 'Kunde Test', 'Kunde', 'DE', 'Europe/Berlin')`,
    [tenant, sub],
  );
  await gemeinsam.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenant]);
  await gemeinsam.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ($1, 'Hermes', 'Guten Tag', false, false, true, false, false)`,
    [tenant],
  );
  return { tenant, sub };
}

async function zweiInstanzen(vorQueryB) {
  const mandant = await kundeVorDemStart();
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam, vorQueryB));
  return { ...mandant, a, b };
}

function fristAbgelaufen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

function stripeAttrappe({ erwarteteKundenanlagen = 1 } = {}) {
  const kundenanlagen = [];
  const checkouts = [];
  const portale = [];
  let alleDa;
  const alleAngekommen = new Promise((fertig) => {
    alleDa = fertig;
  });
  return {
    kundenanlagen,
    checkouts,
    portale,
    async createCustomer({ tenantRef }) {
      kundenanlagen.push(tenantRef);
      const customerId = `cus_${tenantRef}_${kundenanlagen.length}`;
      if (kundenanlagen.length >= erwarteteKundenanlagen) alleDa();
      await Promise.race([alleAngekommen, fristAbgelaufen(WARTEN_AUF_ZWEITEN_MS)]);
      return { customerId };
    },
    async listOpenCheckoutSessions() {
      return [];
    },
    async expireCheckoutSession() {},
    async createSubscriptionCheckoutSession(args) {
      checkouts.push(args);
      return { id: `cs_${checkouts.length}`, url: `${CHECKOUT_URL}${checkouts.length}` };
    },
    async createPortalSession(args) {
      portale.push(args);
      return { id: "bps_frisch", url: PORTAL_URL };
    },
  };
}

function portal(store, { tenant, sub }, billing) {
  return starteSelfServiceApp({
    store,
    runner: runnerFuer(gemeinsam),
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub,
    tenantId: tenant,
    email: `${sub}@kunde.de`,
    aktiv: true,
    audit: () => {},
    config: KONFIG,
    billing,
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
  });
}

async function mitPortal({ store, mandant, billing }, arbeit) {
  const app = await portal(store, mandant, billing);
  try {
    return await arbeit(app);
  } finally {
    await app.close();
  }
}

const abrufen = (app, pfad) => abrufMitFrist(`${app.base}${pfad}`, { headers: { Cookie: app.cookie } });

const checkoutStarten = (app) =>
  abrufMitFrist(`${app.base}/api/self-service/billing/setup-checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: app.cookie },
    body: JSON.stringify({ plan: "starter", sprache: "de" }),
  });

async function kundennummerInDb(tenant) {
  const { rows } = await gemeinsam.query("SELECT stripe_customer_id FROM tenant WHERE id = $1", [tenant]);
  return rows[0].stripe_customer_id;
}

async function aufAAktivieren(a, tenant) {
  await a.setTenantStripe(tenant, { customerId: `cus_aktiv_${tenant}`, paymentMethodId: "pm_von_a", paymentMethodType: "card" });
  await a.setTenantSubscription(tenant, {
    subscriptionId: `sub_aktiv_${tenant}`,
    planSlug: "starter",
    zustand: "aktiv",
    currentPeriodEnd: PERIODENENDE,
  });
}

test("2a: starten zwei Instanzen gleichzeitig den Checkout für denselben Kunden ohne Stripe-Kundennummer, tragen beide Stripe-Sitzungen dieselbe Kundennummer, und genau die steht in der Datenbank", async () => {
  const mandant = await zweiInstanzen();
  const billing = stripeAttrappe({ erwarteteKundenanlagen: 2 });
  const appA = await portal(mandant.a, mandant, billing);
  const appB = await portal(mandant.b, mandant, billing);
  try {
    const antworten = await Promise.all([checkoutStarten(appA), checkoutStarten(appB)]);
    for (const antwort of antworten) assert.equal(antwort.status, HTTP_OK, await antwort.clone().text());
  } finally {
    await appA.close();
    await appB.close();
  }

  assert.equal(billing.checkouts.length, 2, "jede Instanz legt ihre Checkout-Sitzung an");
  const kunden = billing.checkouts.map((sitzung) => sitzung.customerId);
  assert.equal(kunden[0], kunden[1], `beide Checkout-Sitzungen gehören zu einem Stripe-Kunden, waren aber ${kunden.join(" und ")}`);
  assert.equal(await kundennummerInDb(mandant.tenant), kunden[0], "die Datenbank kennt den Stripe-Kunden, an den Stripe die Sitzungen bindet");
});

test("2a: hat B die Stripe-Kundennummer nach dem Start von A gesetzt, benutzt der Checkout auf A diese Kundennummer und legt keinen zweiten Stripe-Kunden an", async () => {
  const mandant = await zweiInstanzen();
  await mandant.b.setTenantStripe(mandant.tenant, { customerId: "cus_von_b" });
  const billing = stripeAttrappe();

  await mitPortal({ store: mandant.a, mandant, billing }, async (app) => {
    const antwort = await checkoutStarten(app);
    assert.equal(antwort.status, HTTP_OK, await antwort.clone().text());
  });

  assert.deepEqual(billing.kundenanlagen, [], "kein neuer Stripe-Kunde");
  assert.deepEqual(billing.checkouts.map((sitzung) => sitzung.customerId), ["cus_von_b"]);
  assert.equal(await kundennummerInDb(mandant.tenant), "cus_von_b");
});

test("2b: hat A eine Karte gebunden und das Abo aktiviert, zeigt B in der Kontoansicht sofort hasCard und den neuen Tarif", async () => {
  const mandant = await zweiInstanzen();
  await aufAAktivieren(mandant.a, mandant.tenant);

  await mitPortal({ store: mandant.b, mandant, billing: stripeAttrappe() }, async (app) => {
    const zustand = await abrufen(app, "/api/self-service/state");
    assert.equal(zustand.status, HTTP_OK);
    const ansicht = await zustand.json();
    assert.equal(ansicht.hasCard, true, "die Kontoansicht auf B kennt die Karte, die A gebunden hat");
    assert.equal(ansicht.subscription.planSlug, "starter", "die Kontoansicht auf B zeigt den Tarif, den A aktiviert hat");
    assert.equal(ansicht.subscription.zustand, "aktiv");

    const status = await abrufen(app, "/api/self-service/billing/status");
    assert.equal(status.status, HTTP_OK);
    const billingAnsicht = await status.json();
    assert.equal(billingAnsicht.hasCard, true, "die Billing-Ansicht auf B kennt die Karte, die A gebunden hat");
    assert.equal(billingAnsicht.planSlug, "starter", "die Billing-Ansicht auf B zeigt den Tarif, den A aktiviert hat");
  });
});

test("2c: ist das Abo auf A aktiv geworden, lehnt der Checkout auf B einen zweiten Abschluss ab und öffnet das Kundenportal", async () => {
  const mandant = await zweiInstanzen();
  await aufAAktivieren(mandant.a, mandant.tenant);
  const billing = stripeAttrappe();

  await mitPortal({ store: mandant.b, mandant, billing }, async (app) => {
    const antwort = await checkoutStarten(app);
    assert.equal(antwort.status, HTTP_OK, await antwort.clone().text());
    assert.deepEqual(await antwort.json(), { url: PORTAL_URL });
  });

  assert.deepEqual(billing.checkouts, [], "kein zweites Abo bei Stripe");
  assert.deepEqual(billing.kundenanlagen, [], "kein neuer Stripe-Kunde");
  assert.equal(billing.portale.length, 1);
  assert.equal(billing.portale[0].customerId, `cus_aktiv_${mandant.tenant}`, "das Portal gehört zum Stripe-Kunden aus der Datenbank");
});

test("2d: ist das Abo nicht lesbar, antwortet der Checkout mit einem Serverfehler und legt weder Stripe-Kunden noch Checkout-Sitzung an", async (t) => {
  t.mock.method(console, "error", () => {});
  const kaputt = { an: false };
  const mandant = await zweiInstanzen(async (text) => {
    if (kaputt.an && ABO_LESEN.test(text)) throw new Error("Datenbank weg");
  });
  const billing = stripeAttrappe();
  kaputt.an = true;

  await mitPortal({ store: mandant.b, mandant, billing }, async (app) => {
    const antwort = await checkoutStarten(app);
    assert.ok(antwort.status >= HTTP_SERVER_ERROR, `Serverfehler erwartet, war ${antwort.status}`);
  });

  assert.deepEqual(billing.checkouts, [], "keine Checkout-Sitzung bei Stripe");
  assert.deepEqual(billing.kundenanlagen, [], "kein Stripe-Kunde");
  assert.equal(await kundennummerInDb(mandant.tenant), null);
});
