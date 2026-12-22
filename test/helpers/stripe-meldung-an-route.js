import crypto from "node:crypto";

import { makeStripeWebhookRoute } from "../../src/billing/eingang.ts";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { ABGLEICH_KONFIG, stripeAbo } from "./abo-abgleich-mit-liste.js";

const MS_JE_SEKUNDE = 1000;
const HTTP_OK = 200;

export const MELDUNG_ZEIT_S = 1767225600;

export const ROUTEN_KONFIG = Object.freeze({
  billing: Object.freeze({ ...ABGLEICH_KONFIG.billing, stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS }),
  server: Object.freeze({ publicUrl: "https://hermes.route.invalid" }),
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

function antwortAttrappe() {
  const antwort = { statusCode: HTTP_OK, body: null };
  antwort.status = (code) => Object.assign(antwort, { statusCode: code });
  antwort.json = (body) => Object.assign(antwort, { body });
  return antwort;
}

export function speicherMitStripeKunde(store, { tenant, kunde = `cus_${tenant}` }) {
  return {
    tenantStripe: () => ({ customerId: kunde, paymentMethodId: null }),
    findTenantByCustomer: (gesucht) => (gesucht === kunde ? { id: tenant } : null),
    setSuspendedAtIfAbsent: async () => {},
    ...store,
  };
}

export async function stripeMeldungSenden(t, { koerper, kopf, abos = [], ...abhaengigkeiten }) {
  const route = makeStripeWebhookRoute({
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
  const antwort = antwortAttrappe();
  t.mock.timers.enable({ apis: ["Date"], now: MELDUNG_ZEIT_S * MS_JE_SEKUNDE });
  try {
    await route({ rawBody: Buffer.from(koerper), headers: { "stripe-signature": kopf ?? signaturKopf(koerper) } }, antwort);
  } finally {
    t.mock.timers.reset();
  }
  return antwort;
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
