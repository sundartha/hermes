import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { config } from "../../src/config.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { SESSION_COOKIE_NAME } from "../../src/kundenkonto/web-auth.js";
import { makePgTestStore } from "../pg-helpers.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { devLoginCookie } from "../gemeinsam/dev-login-cookie.mjs";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { kontingentAus } from "../helpers/freie-minuten.js";

const withStripeStub = makeStripeStub(config, "sk_test_koerper");

const TENANT = "t_dev-user";
const KUNDE = "cus_koerper";
const KARTE = "pm_koerper";
const SITZUNG = "cs_koerper";

const basis = webLoginBasisKonfiguration("https://api.workos.test");
const KONFIGURATION = {
  ...basis,
  tenancy: { selfServiceEnabled: true, multiTenant: true },
  auth: { ...basis.auth, devLoginEnabled: true },
  billing: {
    paymentEnabled: true,
    stripeWebhookSecret: "whsec_koerper",
    stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    stripeStarterPriceId: "price_starter",
    stripeBusinessPriceId: "price_business",
    paymentCurrency: "eur",
    stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
    stripeCustomerRetryDelayMs: 0,
    minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "100", MINUTEN_PRO: "300" }),
  },
  provisioning: { provisioningCountry: "DE" },
};

const LEERE_LISTE = { object: "list", data: [], has_more: false };

function nurBeimAnlegenDerSitzung(stoerung) {
  return async (url, init = {}) => ((init.method ?? "GET") === "GET" ? Response.json(LEERE_LISTE) : stoerung(url, init));
}

const koerperBleibtAus = async (url, init) => ({ ok: true, status: 200, json: () => antwortetNie(url, init) });

const verbindungReisstAb = async () => ({
  ok: true,
  status: 200,
  json: () => Promise.reject(new TypeError("terminated")),
});

async function starteServer() {
  const { store, runner } = await makePgTestStore();
  const app = express();
  app.use(express.json());
  const verdrahtung = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: KONFIGURATION,
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  return { store, verdrahtung, port, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function meldeMandantAn(s, abo) {
  const login = await abrufMitFrist(`http://127.0.0.1:${s.port}/auth/dev-login`, {
    method: "POST",
    redirect: "manual",
  });
  const cookie = await devLoginCookie(login);
  assert.ok(cookie.startsWith(`${SESSION_COOKIE_NAME}=`), "Dev-Login setzt das Sitzungs-Cookie");
  await s.store.setTenantStripe(TENANT, { customerId: KUNDE, paymentMethodId: KARTE });
  if (abo) {
    await s.store.setTenantSubscription(TENANT, abo);
    await s.verdrahtung.accounts.setStatus(TENANT, "active");
  }
  return cookie;
}

async function mitMandant(abo, pruefung) {
  const s = await starteServer();
  try {
    s.cookie = await meldeMandantAn(s, abo);
    await pruefung(s);
  } finally {
    await s.close();
  }
}

const ABRECHNUNG = "/api/self-service/billing";
const CHECKOUT = { method: "POST", pfad: `${ABRECHNUNG}/checkout-session`, body: { plan: "starter" } };
const RUECKKEHR = { method: "GET", pfad: `${ABRECHNUNG}/return?session_id=${SITZUNG}&plan=starter` };
const STATUS = { method: "GET", pfad: `${ABRECHNUNG}/status` };

async function anfrage(s, { method, pfad, body }) {
  const antwort = await request(method, `http://127.0.0.1:${s.port}${pfad}`, { cookie: s.cookie, body });
  const istJson = /application\/json/.test(antwort.headers["content-type"]);
  return { status: antwort.status, location: antwort.location, body: istJson ? JSON.parse(antwort.body) : antwort.body };
}

async function mitStripe(stripe, s, route) {
  let antwort;
  await withStripeStub(stripe, () =>
    mitKurzerFrist(async () => {
      antwort = await anfrage(s, route);
    }),
  );
  return antwort;
}

async function abrechnungsstand(s) {
  const { body: status } = await anfrage(s, STATUS);
  const abo = (await s.store.tenantSubscription(TENANT));
  return { status: status.status, planSlug: status.planSlug ?? null, aboReferenz: abo.subscriptionId ?? null };
}

const NICHT_FREIGESCHALTET = { status: "suspended", planSlug: null, aboReferenz: null };

for (const { ausfall, stoerung } of [
  { ausfall: "bleibt der Körper der Checkout-Sitzung aus", stoerung: koerperBleibtAus },
  { ausfall: "reißt die Verbindung im Körper der Checkout-Sitzung ab", stoerung: verbindungReisstAb },
]) {
  test(`Stripe-Körperfrist: ${ausfall}, antwortet die Kasse mit 502 statt ohne Zahlungsfelder`, () =>
    mitMandant(null, async (s) => {
      const res = await mitStripe(nurBeimAnlegenDerSitzung(stoerung), s, CHECKOUT);
      assert.deepEqual({ status: res.status, body: res.body }, { status: 502, body: { error: "billing_unavailable" } });
    }));
}

test("[NIE1] nach Körperabbruch bei der Rückkehr bleibt der Mandant gesperrt, ohne Plan und ohne Abo-Referenz", async () => {
  for (const stripe of [koerperBleibtAus, verbindungReisstAb]) {
    await mitMandant(null, async (s) => {
      await mitStripe(stripe, s, RUECKKEHR);
      assert.deepEqual(
        await abrechnungsstand(s),
        NICHT_FREIGESCHALTET,
        `Rückkehr nach Körperabbruch (${stripe.name}) darf nicht freischalten`,
      );
    });
  }
});
