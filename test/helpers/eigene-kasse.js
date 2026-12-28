import assert from "node:assert/strict";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const SESSION_GEHEIMNIS = webLoginBasisKonfiguration("").auth.sessionSecret;
const SUB = "sub-eigene-kasse";
const TENANT = "t_sub-eigene-kasse";
const WORKOS_BASIS = "https://api.workos.test";
const PERIODENENDE = 1893456000;
const SITZUNG_TTL_S = 3600;
const ZAHLUNGSSTATUS = "/api/self-service/billing/status";
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;

const EMAIL = "eigene-kasse@kunde.de";
const CUSTOMER = "cus_eigene_kasse";
const ALTES_ABO = "sub_eigene_kasse_alt";
const PUBLIC_URL = "https://hermes.eigene-kasse.test";
const PREIS = Object.freeze({ starter: "price_starter_eigene_kasse", business: "price_business_eigene_kasse" });
const EINRICHTUNG_PREIS = "price_einrichtung_eigene_kasse";
const VEROEFFENTLICHBARER_SCHLUESSEL = "pk_test_eigene_kasse_oeffentlich";
const KASSE = "/api/self-service/billing/checkout-session";

const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

function stripeAttrappe() {
  const aufrufe = [];
  return {
    aufrufe,
    async fetchAttrappe(ziel, init = {}) {
      aufrufe.push(`${init.method ?? "GET"} ${new URL(String(ziel)).pathname}`);
      return Response.json({ error: { type: "invalid_request_error", code: "resource_missing", message: "resource_missing" } }, { status: HTTP_NOT_FOUND });
    },
  };
}

function konfiguration({ abrechnung } = {}) {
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
      stripeStarterPriceId: PREIS.starter,
      stripeBusinessPriceId: PREIS.business,
      stripeNumberSetupPriceId: EINRICHTUNG_PREIS,
      stripePublishableKey: VEROEFFENTLICHBARER_SCHLUESSEL,
      stripeCustomerRetryDelayMs: 0,
      ...abrechnung,
    },
    safety: { ...config.safety, ...basis.safety },
  };
}

function aboInKopie(zustand) {
  if (zustand === "ohne_abo") return { zustand };
  return { subscriptionId: ALTES_ABO, planSlug: "starter", currentPeriodEnd: PERIODENENDE, cancelAtPeriodEnd: false, zustand, endetAm: null };
}

async function anmelden(runner) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB, email: EMAIL });
  await accounts.setStatus(TENANT, "suspended");
  const { id } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SESSION_GEHEIMNIS))}`;
}

async function starteHermes(zustand, aenderung) {
  const { store, runner } = await makePgTestStore();
  await legeMandantAn(store, TENANT, { status: "suspended", idpSubject: SUB });
  await store.setTenantStripe(TENANT, { customerId: CUSTOMER, paymentMethodId: null });
  await store.setTenantSubscription(TENANT, aboInKopie(zustand));
  const app = express();
  app.use(express.json());
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(aenderung),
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
    cookie,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

export async function mitHermes(zustand, ablauf, aenderung) {
  const stripe = stripeAttrappe();
  const hermes = await starteHermes(zustand, aenderung);
  try {
    await withStripeStub(stripe.fetchAttrappe, () => ablauf(hermes, stripe));
  } finally {
    await hermes.close();
  }
}

export async function zahlungsstatus(hermes) {
  const res = await request("GET", `${hermes.base}${ZAHLUNGSSTATUS}?sprache=de`, { cookie: hermes.cookie });
  assert.equal(res.status, HTTP_OK, res.body);
  return JSON.parse(res.body);
}

function alsJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function sende(hermes, pfad, { methode = "POST", body, cookies = [hermes.cookie] }) {
  const res = await request(methode, `${hermes.base}${pfad}`, { cookie: cookies.join("; "), body });
  return { status: res.status, roh: res.body, koerper: alsJson(res.body) };
}

export const kurz = ({ status, koerper }) => ({ status, koerper });

export const oeffne = (hermes) => sende(hermes, KASSE, { body: { plan: "starter", sprache: "de" } });
