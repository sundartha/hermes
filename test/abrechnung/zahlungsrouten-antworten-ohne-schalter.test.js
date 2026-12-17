import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { stripeAboFuer } from "../helpers/abo-ueber-abgleich.js";
import { PLAN_PRICE_BOOT_ENV, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_BAD_REQUEST = 400;
const ZEITGRENZE_MS = 120_000;
const PERIODENENDE_S = 1_893_456_000;

const MANDANT = "t_sub-ohne-schalter";
const IDENTITAET = "sub-ohne-schalter";
const KUNDE = "cus_ohne_schalter";
const KARTE = "pm_ohne_schalter";
const SITZUNG = "cs_ohne_schalter";
const ABO = "sub_stripe_ohne_schalter";
const CHECKOUT_ADRESSE = `https://stripe.test/c/${SITZUNG}`;

const stripeAttrappe = (config) => ({
  createSubscriptionCheckoutSession: async () => ({ url: CHECKOUT_ADRESSE, sessionId: SITZUNG }),
  listCustomerSubscriptions: async () => [stripeAboFuer({ config, planSlug: "starter", aboKennung: ABO, kunde: KUNDE })],
  retrievePaymentMethodType: async () => null,
  scheduleCancellation: async ({ subscriptionId }) => ({ subscriptionId, cancelAtPeriodEnd: true }),
  unscheduleCancellation: async ({ subscriptionId }) => ({ subscriptionId, cancelAtPeriodEnd: false }),
});

async function starteSelbstbedienung(abo) {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: MANDANT, status: "active", firstName: "Kunde", ownerName: "Kunde", idpSubject: IDENTITAET });
  store.setTenantStripe(MANDANT, { customerId: KUNDE, paymentMethodId: KARTE });
  if (abo) store.setTenantSubscription(MANDANT, abo);
  const config = withConfigNamespaces({
    paymentEnabled: false,
    publicUrl: "https://test.local",
    stripeStarterPriceId: "price_starter",
    stripeBusinessPriceId: "price_business",
    stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
  });
  return starteSelfServiceApp({
    store,
    runner,
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub: IDENTITAET,
    tenantId: MANDANT,
    email: "ohne-schalter@kunde.invalid",
    aktiv: true,
    audit: () => {},
    config,
    billing: stripeAttrappe(config),
    provision: async () => {},
    auditStore: { record: async () => {} },
  });
}

const laufendesAbo = (cancelAtPeriodEnd) => ({
  subscriptionId: ABO,
  planSlug: "starter",
  currentPeriodEnd: PERIODENENDE_S,
  cancelAtPeriodEnd,
});

const SELBSTBEDIENUNG_FAELLE = [
  { name: "Bezahlseite liefert die Stripe-Adresse", pfad: "setup-checkout", koerper: { plan: "starter" }, antwort: { url: CHECKOUT_ADRESSE } },
  { name: "Kündigung wird vorgemerkt", pfad: "cancel", koerper: {}, abo: laufendesAbo(false), antwort: { cancelAtPeriodEnd: true, currentPeriodEnd: PERIODENENDE_S } },
  { name: "Rücknahme der Kündigung wirkt", pfad: "resume", koerper: {}, abo: laufendesAbo(true), antwort: { cancelAtPeriodEnd: false, currentPeriodEnd: PERIODENENDE_S } },
];

for (const fall of SELBSTBEDIENUNG_FAELLE) {
  test(`Selbstbedienung mit ausgeschaltetem Zahlungsschalter: ${fall.name}`, async () => {
    const app = await starteSelbstbedienung(fall.abo);
    try {
      const res = await abrufMitFrist(`${app.base}/api/self-service/billing/${fall.pfad}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: app.cookie },
        body: JSON.stringify(fall.koerper),
      });
      const antwort = await res.json();
      assert.deepEqual(antwort, fall.antwort, `${fall.pfad} antwortet wie mit eingeschalteter Zahlung`);
      assert.equal(res.status, HTTP_OK);
    } finally {
      await app.close();
    }
  });
}

test("Selbstbedienung mit ausgeschaltetem Zahlungsschalter: Rückkehr von Stripe gleicht das Abo ab und leitet ins Portal", async () => {
  const app = await starteSelbstbedienung();
  try {
    const res = await abrufMitFrist(`${app.base}/api/self-service/billing/return?session_id=${SITZUNG}&plan=starter`, {
      headers: { cookie: app.cookie },
      redirect: "manual",
    });
    await res.arrayBuffer();
    assert.equal(res.status, HTTP_FOUND, "die Rückkehr antwortet mit der Umleitung, nicht mit payment_disabled");
    assert.match(res.headers.get("location"), /sub=ok/);
  } finally {
    await app.close();
  }
});

const OFFENES_ABO = {
  id: ABO,
  object: "subscription",
  customer: KUNDE,
  status: "past_due",
  cancel_at_period_end: false,
  items: { object: "list", data: [{ id: `si_${ABO}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID } }] },
};

async function stripeMitOffenemAbo(t) {
  const server = http.createServer((anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://stripe.invalid");
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === KUNDE)
      return antwort.end(JSON.stringify({ object: "list", data: [OFFENES_ABO], has_more: false }));
    return antwort.end(JSON.stringify(OFFENES_ABO));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((zu) => server.close(zu)));
  return `http://127.0.0.1:${server.address().port}`;
}

const ZAHLUNG_UMGEBUNG = {
  PAYMENT_ENABLED: "false",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.ohne-schalter.invalid",
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
};

const ZAHLUNG_OFFEN = JSON.stringify({
  id: "evt_ohne_schalter",
  type: "invoice.payment_action_required",
  data: { object: { customer: KUNDE } },
});

function sendeEreignis(srv, signatur) {
  return abrufMitFrist(`${srv.localUrl}/webhooks/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": signatur },
    body: ZAHLUNG_OFFEN,
  });
}

async function serverZeitS(srv) {
  const { rows } = await srv.sql("SELECT floor(extract(epoch FROM now()))::int AS jetzt", []);
  return rows[0].jetzt;
}

test("Stripe-Webhook mit PAYMENT_ENABLED=false: signiertes Ereignis wird angewendet, falsche Signatur abgelehnt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const stripeAdresse = await stripeMitOffenemAbo(t);
  const srv = await starteHermesAufPglite({
    env: { ...ZAHLUNG_UMGEBUNG, STRIPE_API_BASE: stripeAdresse },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", stripeCustomerId: KUNDE }] }),
  });
  const aboZustand = async () => {
    const { rows } = await srv.sql("SELECT abo_zustand FROM tenant WHERE id = $1", [BOOTSTRAP_TENANT_ID]);
    return rows[0].abo_zustand;
  };
  try {
    const zeit = await serverZeitS(srv);
    const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${ZAHLUNG_OFFEN}`).digest("hex");

    const gefaelscht = await sendeEreignis(srv, `t=${zeit},v1=${"0".repeat(pruefsumme.length)}`);
    assert.equal(gefaelscht.status, HTTP_BAD_REQUEST, "falsche Signatur wird abgelehnt, die Route gibt es ohne Schalter");
    assert.deepEqual(await gefaelscht.json(), { error: "invalid_signature" });
    assert.notEqual(await aboZustand(), "zahlung_offen", "ein abgelehntes Ereignis ändert nichts");

    const angenommen = await sendeEreignis(srv, `t=${zeit},v1=${pruefsumme}`);
    assert.equal(angenommen.status, HTTP_OK, "das signierte Ereignis wird angenommen");
    assert.deepEqual(await angenommen.json(), { received: true });
    assert.equal(await aboZustand(), "zahlung_offen", "das Ereignis weckt den Abgleich, Stripe liefert past_due");
  } finally {
    await srv.stop();
  }
});
