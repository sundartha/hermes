import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const SESSION_GEHEIMNIS = webLoginBasisKonfiguration("").auth.sessionSecret;
const SUB = "sub-nur-bezahlseite";
const TENANT = "t_sub-nur-bezahlseite";
const CUSTOMER = "cus_nur_bezahlseite";
const PUBLIC_URL = "https://test.local";
const STARTER_PREIS = "price_starter_nur_bezahlseite";
const EINRICHTUNG_PREIS = "price_einrichtung_nur_bezahlseite";
const SITZUNG_TTL_S = 3600;
const WORKOS_BASIS = "https://api.workos.test";

const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

function stripeAttrappe() {
  const aufrufe = [];
  const fetchAttrappe = async (url, opts = {}) => {
    const pfad = new URL(String(url)).pathname;
    aufrufe.push({ pfad, methode: opts.method });
    if (pfad === "/v1/checkout/sessions" && (opts.method ?? "GET") === "GET") return Response.json({ object: "list", data: [], has_more: false });
    if (pfad === "/v1/checkout/sessions") return Response.json({ id: "cs_nur_bezahlseite", url: "https://checkout.stripe.test/c/x" });
    if (pfad === "/v1/subscriptions") return Response.json({ id: "sub_nur_bezahlseite", status: "active" });
    return Response.json({ id: CUSTOMER });
  };
  return { aufrufe, fetchAttrappe };
}

function konfiguration() {
  const basis = webLoginBasisKonfiguration(WORKOS_BASIS);
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...basis.auth, workosManagementApiKey: "" },
    server: { ...config.server, publicUrl: PUBLIC_URL, webDistDir: "" },
    billing: {
      ...config.billing,
      paymentEnabled: true,
      paymentCurrency: "eur",
      stripeStarterPriceId: STARTER_PREIS,
      stripeNumberSetupPriceId: EINRICHTUNG_PREIS,
      stripeCustomerRetryDelayMs: 0,
    },
    safety: { ...config.safety, ...basis.safety },
  };
}

async function anmelden(runner) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "nur-bezahlseite@kunde.de" });
  await accounts.setStatus(TENANT, "active");
  const { id } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SESSION_GEHEIMNIS))}`;
}

async function setup() {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: TENANT, status: "active", idpSubject: SUB });
  store.save();
  await store.drainFlushes();
  await store.setTenantStripe(TENANT, { customerId: CUSTOMER, paymentMethodId: null });
  await store.setTenantSubscription(TENANT, { zustand: "ohne_abo" });
  const app = express();
  app.use(express.json());
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async () => {} },
  });
  const cookie = await anmelden(runner);
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    cookie,
    store,
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

async function mitApp(fn) {
  const stripe = stripeAttrappe();
  const app = await setup();
  try {
    await withStripeStub(stripe.fetchAttrappe, () => fn(app, stripe));
  } finally {
    await app.close();
  }
}

test("Kunde ruft die Bezahlseite ohne Tarif auf: 400 plan_required, keine Session bei Stripe", async () => {
  await mitApp(async (app, stripe) => {
    const res = await request("POST", `${app.base}/api/self-service/billing/setup-checkout`, {
      cookie: app.cookie,
      body: { sprache: "de" },
    });
    assert.equal(res.status, HTTP_BAD_REQUEST, `ohne Tarif gibt es keine Bezahlseite (nur Karte), sondern 400: ${res.body}`);
    assert.deepEqual(JSON.parse(res.body), { error: "plan_required" });
    assert.deepEqual(
      stripe.aufrufe.filter((aufruf) => aufruf.pfad === "/v1/checkout/sessions"),
      [],
      "ohne Tarif legt Hermes bei Stripe keine Checkout-Session an",
    );
  });
});

test("Angemeldeter Kunde ruft das Direkt-Abo auf: die Route gibt es nicht mehr (404), kein Abo bei Stripe, Kunde bleibt ohne Abo", async () => {
  await mitApp(async (app, stripe) => {
    const res = await request("POST", `${app.base}/api/self-service/billing/subscribe`, {
      cookie: app.cookie,
      body: { plan: "starter" },
    });
    assert.equal(res.status, HTTP_NOT_FOUND, `POST /api/self-service/billing/subscribe ist gelöscht und antwortet 404: ${res.status} ${res.body}`);
    assert.deepEqual(
      stripe.aufrufe.filter((aufruf) => aufruf.pfad === "/v1/subscriptions"),
      [],
      "ein Abo entsteht nur auf der Stripe-Bezahlseite",
    );
    assert.equal((await app.store.tenantSubscription(TENANT)).zustand, "ohne_abo");
  });
});

test("Interne Karten-Routen sind gelöscht: POST /api/billing/setup-checkout und GET /api/billing/checkout-return antworten auch vom eigenen Rechner 404", async () => {
  const srv = await starteHermesAufPglite();
  try {
    const sitzung = await abrufMitFrist(`${srv.localUrl}/api/billing/setup-checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(sitzung.status, HTTP_NOT_FOUND, "POST /api/billing/setup-checkout ist gelöscht und antwortet 404");
    const rueckkehr = await abrufMitFrist(`${srv.localUrl}/api/billing/checkout-return?session_id=cs_intern`);
    assert.equal(rueckkehr.status, HTTP_NOT_FOUND, "GET /api/billing/checkout-return ist gelöscht und antwortet 404");
  } finally {
    await srv.stop();
  }
});
