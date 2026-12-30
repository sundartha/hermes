import crypto from "node:crypto";
import express from "express";

import { installGlobalMiddleware } from "../../src/app.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeRouteMitVerarbeitung } from "../gemeinsam/stripe-route-mit-verarbeitung.js";
import { ABGLEICH_KONFIG, stripeAbo } from "./abo-abgleich-mit-liste.js";

const MS_JE_SEKUNDE = 1000;
const STRIPE_WEBHOOK_PFAD = "/webhooks/stripe";
const UNERREICHBARES_LIMIT_PRO_MIN = 1000;

export const MELDUNG_ZEIT_S = 1767225600;

export const ROUTEN_KONFIG = Object.freeze({
  billing: Object.freeze({ ...ABGLEICH_KONFIG.billing, stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS }),
  server: Object.freeze({ publicUrl: "https://hermes.route.invalid" }),
  safety: Object.freeze({ rateLimitPerMin: UNERREICHBARES_LIMIT_PRO_MIN, serverInstanzen: 1 }),
});

export function signaturKopf(koerper, { geheimnis = STRIPE_ROUTEN_GEHEIMNIS, zeitS = MELDUNG_ZEIT_S } = {}) {
  const mac = crypto.createHmac("sha256", geheimnis).update(`${zeitS}.${koerper}`).digest("hex");
  return `t=${zeitS},v1=${mac}`;
}

export function checkoutAbgeschlossen(kunde) {
  return JSON.stringify({
    id: `evt_checkout_${kunde}`,
    type: "checkout.session.completed",
    data: { object: { object: "checkout.session", id: `cs_${kunde}`, customer: kunde } },
  });
}

export function speicherMitStripeKunde(store, { tenant, kunde = `cus_${tenant}` }) {
  const speicher = {
    tenantStripe: () => ({ customerId: kunde, paymentMethodId: null }),
    findTenantByCustomer: (gesucht) => (gesucht === kunde ? { id: tenant } : null),
    setSuspendedAtIfAbsent: async () => {},
    ensureTenant: async () => true,
    ...store,
  };
  return {
    aboGelesen: async (id) => ({ abo: (await speicher.tenantSubscription(id)), stripe: speicher.tenantStripe(id) }),
    ...speicher,
  };
}

export async function stripeMeldungSenden(t, { koerper, kopf, abos = [], ...abhaengigkeiten }) {
  const { route } = stripeRouteMitVerarbeitung({
    mandantFuerStripeKunde: (kunde) => abhaengigkeiten.store.findTenantByCustomer(kunde),
    sendeAlarm: () => {},
    config: ROUTEN_KONFIG,
    messaging: null,
    accounts: { setStatus: async () => {} },
    sessions: { invalidateByTenant: async () => {} },
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    numberProvisioner: null,
    nummernFreigabe: null,
    auditStore: { record: async () => {} },
    audit: () => {},
    ...abhaengigkeiten,
    billing: {
      listCustomerSubscriptions: async () => abos,
      retrievePaymentMethodType: async () => null,
    },
  });
  const app = express();
  installGlobalMiddleware({ app, config: ROUTEN_KONFIG });
  let verarbeitung;
  app.post(STRIPE_WEBHOOK_PFAD, (req, res) => {
    verarbeitung = route(req, res);
  });
  const server = await new Promise((resolve) => {
    const laufend = app.listen(0, "127.0.0.1", () => resolve(laufend));
  });
  t.mock.timers.enable({ apis: ["Date"], now: MELDUNG_ZEIT_S * MS_JE_SEKUNDE });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}${STRIPE_WEBHOOK_PFAD}`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": kopf ?? signaturKopf(koerper) },
      body: koerper,
    });
    await verarbeitung;
    return { statusCode: antwort.status, body: await antwort.json() };
  } finally {
    t.mock.timers.reset();
    await new Promise((resolve) => server.close(resolve));
  }
}

export function bezahltMitTarif(t, { store, tenant, tarif = "starter", preis, ...abhaengigkeiten }) {
  const kunde = `cus_${tenant}`;
  return stripeMeldungSenden(t, {
    ...abhaengigkeiten,
    store: speicherMitStripeKunde(store, { tenant, kunde }),
    koerper: checkoutAbgeschlossen(kunde),
    abos: [stripeAbo({ id: `sub_${tenant}`, tarif, preis })],
  });
}
