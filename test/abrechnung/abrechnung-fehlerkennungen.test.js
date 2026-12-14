import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import express from "express";

import { makeBillingRoutes } from "../../src/routes/api-billing.ts";
import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_FALSCHES_GEHEIMNIS, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { makePgTestStore } from "../pg-helpers.js";

const KENNUNG = /^[a-z0-9_]+$/;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const HTTP_UNAVAILABLE = 503;
const MS_JE_SEKUNDE = 1000;
const FESTE_ZEIT_MS = Date.parse("2026-12-14T08:00:00.000Z");
const MANDANT = "t_fehlerkennung_abrechnung";
const UEBERLAUF_USD_CENTS = Number.MAX_SAFE_INTEGER;
const ABGESCHALTET = { paymentEnabled: false };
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
      billing: { getCheckoutSessionResult: async () => ({ customerId: "cus_fremd" }) },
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
  { route: "POST /api/billing/flush-meters", ausloeser: "Zahlung abgeschaltet", konfig: ABGESCHALTET, methode: "POST", pfad: "/api/billing/flush-meters", status: HTTP_NOT_FOUND, kennung: "payment_disabled" },
  { route: "POST /api/billing/setup-checkout", ausloeser: "Zahlung abgeschaltet", konfig: ABGESCHALTET, methode: "POST", pfad: "/api/billing/setup-checkout", status: HTTP_NOT_FOUND, kennung: "payment_disabled" },
  { route: "GET /api/billing/checkout-return", ausloeser: "Zahlung abgeschaltet", konfig: ABGESCHALTET, methode: "GET", pfad: "/api/billing/checkout-return?session_id=cs_1", status: HTTP_NOT_FOUND, kennung: "payment_disabled" },
  { route: "GET /api/billing/checkout-return", ausloeser: "ohne session_id", konfig: EINGESCHALTET, methode: "GET", pfad: "/api/billing/checkout-return", status: HTTP_BAD_REQUEST, kennung: "session_id_required" },
  { route: "GET /api/billing/checkout-return", ausloeser: "fremde Sitzung", konfig: EINGESCHALTET, methode: "GET", pfad: "/api/billing/checkout-return?session_id=cs_fremd", status: HTTP_FORBIDDEN, kennung: "customer_mismatch" },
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

const ABO_ENDE = JSON.stringify({
  id: "evt_fehlerkennung",
  type: "customer.subscription.deleted",
  data: { object: { id: "sub_fehlerkennung", customer: "cus_fehlerkennung", metadata: { tenant: MANDANT } } },
});

function auditScheitert() {
  throw new Error("Audit-Ziel nicht erreichbar");
}

const WEBHOOK_FAELLE = [
  { ausloeser: "Zahlung abgeschaltet", konfig: ABGESCHALTET, auditScheitert: false, rohkoerper: ABO_ENDE, geheimnis: STRIPE_ROUTEN_GEHEIMNIS, status: HTTP_NOT_FOUND, kennung: "payment_disabled" },
  { ausloeser: "falsche Signatur", konfig: EINGESCHALTET, auditScheitert: false, rohkoerper: ABO_ENDE, geheimnis: STRIPE_FALSCHES_GEHEIMNIS, status: HTTP_BAD_REQUEST, kennung: "invalid_signature" },
  { ausloeser: "unlesbarer Körper", konfig: EINGESCHALTET, auditScheitert: false, rohkoerper: "kein-json", geheimnis: STRIPE_ROUTEN_GEHEIMNIS, status: HTTP_BAD_REQUEST, kennung: "bad_payload" },
  { ausloeser: "Anwenden wirft, Ereignis nicht angewendet", konfig: EINGESCHALTET, auditScheitert: true, rohkoerper: ABO_ENDE, geheimnis: STRIPE_ROUTEN_GEHEIMNIS, status: HTTP_UNAVAILABLE, kennung: "event_not_applied" },
];

for (const fall of WEBHOOK_FAELLE) {
  test(`POST /webhooks/stripe, ${fall.ausloeser}: ${String(fall.status)} mit der Kennung ${fall.kennung}`, async (t) => {
    const { store } = await makePgTestStore();
    t.mock.method(console, "error", () => {});
    t.mock.timers.enable({ apis: ["Date"], now: FESTE_ZEIT_MS });
    const route = makeStripeWebhookRoute({
      config: withConfigNamespaces(fall.konfig),
      store,
      audit: fall.auditScheitert ? auditScheitert : () => {},
      accounts: {},
      sessions: {},
      billing: {},
      provision: async () => {},
    });
    const req = {
      rawBody: Buffer.from(fall.rohkoerper),
      headers: { "stripe-signature": stripeSignatur(fall.rohkoerper, fall.geheimnis) },
    };
    const res = antwortAttrappe();
    await route(req, res);
    assert.equal(res.statusCode, fall.status);
    assert.match(res.body.error, KENNUNG, `error ist eine Kennung, kein Satz: ${res.body.error}`);
    assert.deepEqual(res.body, { error: fall.kennung }, `erwartet { error: "${fall.kennung}" }`);
  });
}
