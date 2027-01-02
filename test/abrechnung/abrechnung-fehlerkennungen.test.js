import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import express from "express";

import { makeBillingRoutes } from "../../src/billing/routen/api-billing.ts";
import { makeStripeWebhookRoute } from "../../src/billing/routen/stripe-webhook.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { STRIPE_FALSCHES_GEHEIMNIS, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const KENNUNG = /^[a-z0-9_]+$/;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
const HTTP_UNAVAILABLE = 503;
const MS_JE_SEKUNDE = 1000;
const FESTE_ZEIT_MS = Date.parse("2026-12-14T08:00:00.000Z");
const MANDANT = "t_fehlerkennung_abrechnung";
const UEBERLAUF_USD_CENTS = Number.MAX_SAFE_INTEGER;
const EINGESCHALTET = { paymentEnabled: true, stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS };

async function mitAbrechnung(billingKonfig, ablauf) {
  const { store } = await makePgTestStore();
  const app = express();
  app.use(express.json());
  app.use(
    makeBillingRoutes({
      config: withConfigNamespaces(billingKonfig),
      store,
      audit: () => {},
      billing: {},
      tenant: { requireTenant: () => MANDANT },
      costTruing: {},
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  try {
    return await ablauf(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

const ABRECHNUNG_FAELLE = [
  { route: "GET /api/billing/platform-costs", ausloeser: "Fixkosten nicht berechenbar", konfig: { ...EINGESCHALTET, platformFixedCostUsdCentsPerMonth: UEBERLAUF_USD_CENTS }, methode: "GET", pfad: "/api/billing/platform-costs", status: HTTP_SERVER_ERROR, kennung: "fixed_costs_not_computable" },
];

for (const fall of ABRECHNUNG_FAELLE) {
  test(`${fall.route}, ${fall.ausloeser}: ${String(fall.status)} mit der Kennung ${fall.kennung}`, async () => {
    const antwort = await mitAbrechnung(fall.konfig, async (basis) => {
      const res = await abrufMitFrist(`${basis}${fall.pfad}`, { method: fall.methode });
      return { status: res.status, koerper: await res.json() };
    });
    assert.equal(antwort.status, fall.status);
    assert.match(antwort.koerper.error, KENNUNG, `error ist eine Kennung, kein Satz: ${antwort.koerper.error}`);
    assert.deepEqual(antwort.koerper, { error: fall.kennung }, `erwartet { error: "${fall.kennung}" }`);
  });
}

function stripeSignatur(rohkoerper, geheimnis) {
  const zeitpunkt = Math.floor(FESTE_ZEIT_MS / MS_JE_SEKUNDE);
  const pruefsumme = crypto.createHmac("sha256", geheimnis).update(`${String(zeitpunkt)}.${rohkoerper}`).digest("hex");
  return `t=${String(zeitpunkt)},v1=${pruefsumme}`;
}

function antwortAttrappe() {
  const res = { statusCode: null, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (koerper) => {
    res.body = koerper;
    return res;
  };
  return res;
}

const STRIPE_KUNDE = "cus_fehlerkennung";

const ABO_ENDE = JSON.stringify({
  id: "evt_fehlerkennung",
  type: "customer.subscription.deleted",
  data: { object: { id: "sub_fehlerkennung", customer: STRIPE_KUNDE, metadata: { tenant: MANDANT } } },
});

async function kundeAnlegen(store) {
  await legeMandantAn(store, MANDANT);
  await store.setTenantStripe(MANDANT, { customerId: STRIPE_KUNDE });
}

async function meldungAnRoute(t, store, { rohkoerper, geheimnis }) {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: FESTE_ZEIT_MS });
  await kundeAnlegen(store);
  const route = makeStripeWebhookRoute({
    mandantFuerStripeKunde: (kunde) => store.findTenantByCustomer(kunde),
    sendeAlarm: () => {},
    config: withConfigNamespaces(EINGESCHALTET),
    store,
    audit: () => {},
    accounts: {},
    sessions: {},
    billing: {},
    reiheStripeKundeEin: async () => {},
    provision: async () => {},
  });
  const res = antwortAttrappe();
  await route({ rawBody: Buffer.from(rohkoerper), headers: { "stripe-signature": stripeSignatur(rohkoerper, geheimnis) } }, res);
  return { status: res.statusCode, koerper: res.body };
}

const WEBHOOK_FAELLE = [
  { ausloeser: "falsche Signatur", rohkoerper: ABO_ENDE, geheimnis: STRIPE_FALSCHES_GEHEIMNIS, kennung: "invalid_signature" },
  { ausloeser: "unlesbarer Körper", rohkoerper: "kein-json", geheimnis: STRIPE_ROUTEN_GEHEIMNIS, kennung: "bad_payload" },
];

for (const { ausloeser, kennung, ...meldung } of WEBHOOK_FAELLE) {
  test(`POST /webhooks/stripe, ${ausloeser}: 400 mit der Kennung ${kennung}`, async (t) => {
    const { store } = await makePgTestStore();

    assert.deepEqual(await meldungAnRoute(t, store, meldung), { status: HTTP_BAD_REQUEST, koerper: { error: kennung } });
  });
}

test("POST /webhooks/stripe, Meldung nicht speicherbar: 503 mit der Kennung event_not_applied", async (t) => {
  const { store, db } = await makePgTestStore();
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "stripe_kunde_abgleich", bei: "INSERT" });

  const antwort = await meldungAnRoute(t, store, { rohkoerper: ABO_ENDE, geheimnis: STRIPE_ROUTEN_GEHEIMNIS });
  await stoerung.beheben();

  assert.deepEqual(antwort, { status: HTTP_UNAVAILABLE, koerper: { error: "event_not_applied" } });
});
