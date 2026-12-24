import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const SESSION_GEHEIMNIS = webLoginBasisKonfiguration("").auth.sessionSecret;
const SUB = "sub-bezahlseite";
const TENANT = "t_sub-bezahlseite";
const CUSTOMER = "cus_bezahlseite";
const ABO = "sub_bezahlseite";
const PUBLIC_URL = "https://test.local";
const STARTER_PREIS = "price_starter_bezahlseite";
const EINRICHTUNG_PREIS = "price_einrichtung_rufnummer";
const CHECKOUT_URL = "https://checkout.stripe.test/c/cs_bezahlseite";
const PORTAL_URL = "https://billing.stripe.test/p/session/bezahlseite";
const CHECKOUT_PFAD = "/v1/checkout/sessions";
const PORTAL_PFAD = "/v1/billing_portal/sessions";
const PERIODENENDE = 1893456000;
const EINRICHTUNG_RUFNUMMER_CENT = 200;
const GEBUEHR_AUS_ALTER_EINSTELLUNG_CENT = 500;
const ZUSTIMMUNG_DE = "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt.";
const ZUSTIMMUNG_EN = "I expressly request that Sundartha begins providing the service before the withdrawal period expires.";
const SITZUNG_TTL_S = 3600;
const WORKOS_BASIS = "https://api.workos.test";

const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

function stripeAttrappe() {
  const aufrufe = [];
  const fetchAttrappe = async (url, opts = {}) => {
    const pfad = new URL(String(url)).pathname;
    aufrufe.push({ pfad, methode: opts.method, felder: new URLSearchParams(String(opts.body ?? "")) });
    if (pfad === PORTAL_PFAD) return Response.json({ id: "bps_bezahlseite", url: PORTAL_URL, customer: CUSTOMER });
    if (pfad === CHECKOUT_PFAD && (opts.method ?? "GET") === "GET") return Response.json({ object: "list", data: [], has_more: false });
    if (pfad === CHECKOUT_PFAD) return Response.json({ id: "cs_bezahlseite", url: CHECKOUT_URL });
    return Response.json({ id: CUSTOMER });
  };
  return { aufrufe, fetchAttrappe };
}

function konfiguration(abrechnungAenderung = {}) {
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
      numberSetupFeeCents: GEBUEHR_AUS_ALTER_EINSTELLUNG_CENT,
      ...abrechnungAenderung,
    },
    safety: { ...config.safety, ...basis.safety },
  };
}

function abo(zustand) {
  if (zustand === "ohne_abo") return { zustand };
  return { subscriptionId: ABO, planSlug: "starter", currentPeriodEnd: PERIODENENDE, cancelAtPeriodEnd: false, zustand, endetAm: null };
}

async function anmelden(runner) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "bezahlseite@kunde.de" });
  await accounts.setStatus(TENANT, "active");
  const { id } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SESSION_GEHEIMNIS))}`;
}

async function setup(zustand, abrechnungAenderung) {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: TENANT, status: "active", idpSubject: SUB });
  store.save();
  await store.drainFlushes();
  await store.setTenantStripe(TENANT, { customerId: CUSTOMER, paymentMethodId: null });
  await store.setTenantSubscription(TENANT, abo(zustand));
  const app = express();
  app.use(express.json());
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(abrechnungAenderung),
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
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

async function mitApp(zustand, fn, abrechnungAenderung) {
  const stripe = stripeAttrappe();
  const app = await setup(zustand, abrechnungAenderung);
  try {
    await withStripeStub(stripe.fetchAttrappe, () => fn(app, stripe));
  } finally {
    await app.close();
  }
}

const bezahlen = (app, body) =>
  request("POST", `${app.base}/api/self-service/billing/setup-checkout`, { cookie: app.cookie, body });

const aufrufeAn = (stripe, pfad) => stripe.aufrufe.filter((aufruf) => aufruf.pfad === pfad);
const angelegteSessions = (stripe) => aufrufeAn(stripe, CHECKOUT_PFAD).filter((aufruf) => aufruf.methode === "POST");

function einzigeSession(stripe) {
  const sessions = angelegteSessions(stripe);
  assert.equal(sessions.length, 1, "genau eine Checkout-Session bei Stripe");
  return sessions[0].felder;
}

test("Neukunde wählt Starter: eine Abo-Session mit Tarifpreis und Einrichtung Rufnummer, ohne Zahlungsarten, Antwort mit der URL", async () => {
  await mitApp("ohne_abo", async (app, stripe) => {
    const res = await bezahlen(app, { plan: "starter", widerrufBeginn: true, sprache: "de" });
    assert.equal(res.status, 200, res.body);
    assert.deepEqual(JSON.parse(res.body), { url: CHECKOUT_URL });
    const felder = einzigeSession(stripe);
    assert.equal(felder.get("mode"), "subscription");
    assert.equal(felder.get("line_items[0][price]"), STARTER_PREIS);
    assert.equal(felder.get("line_items[0][quantity]"), "1");
    assert.equal(felder.get("line_items[1][price]"), EINRICHTUNG_PREIS, "die zweite Position ist der Preis Einrichtung Rufnummer");
    assert.equal(felder.get("line_items[1][quantity]"), "1", "die Einrichtung Rufnummer steht mit Menge 1 in der Session");
    assert.equal(felder.get("line_items[2][price]"), null, "die Session hat genau zwei Positionen");
    const zahlungsarten = [...felder.keys()].filter((feld) => feld.startsWith("payment_method_types"));
    assert.deepEqual(zahlungsarten, [], "die Session schränkt die Zahlungsarten nie ein");
    assert.equal(aufrufeAn(stripe, PORTAL_PFAD).length, 0, "ohne laufendes Abo kein Kundenportal");
  });
});

test("Neukunde ohne widerrufBeginn im Körper: Hermes verlangt keine eigene Zustimmung, die Session entsteht mit Pflicht-Häkchen", async () => {
  await mitApp("ohne_abo", async (app, stripe) => {
    const res = await bezahlen(app, { plan: "starter", sprache: "de" });
    assert.equal(res.status, 200, `ohne widerrufBeginn keine Ablehnung consent_required, ist aber ${res.status} ${res.body}`);
    assert.deepEqual(JSON.parse(res.body), { url: CHECKOUT_URL });
    const felder = einzigeSession(stripe);
    assert.equal(felder.get("consent_collection[terms_of_service]"), "required", "die Zustimmung holt das Pflicht-Häkchen auf der Stripe-Seite ein");
  });
});

const ZUSTIMMUNG_JE_SPRACHE = [
  ["de", ZUSTIMMUNG_DE],
  ["en", ZUSTIMMUNG_EN],
];

for (const [sprache, wortlaut] of ZUSTIMMUNG_JE_SPRACHE) {
  test(`Bezahlseite in Sprache ${sprache}: Pflicht-Häkchen mit dem Widerrufs-Wortlaut, keine Widerrufs-Metadaten`, async () => {
    await mitApp("ohne_abo", async (app, stripe) => {
      const res = await bezahlen(app, { plan: "starter", widerrufBeginn: true, sprache });
      assert.equal(res.status, 200, res.body);
      const felder = einzigeSession(stripe);
      assert.equal(felder.get("consent_collection[terms_of_service]"), "required", "das Häkchen auf der Stripe-Seite ist Pflicht");
      const text = felder.get("custom_text[terms_of_service_acceptance][message]") ?? "";
      assert.ok(text.startsWith(wortlaut), `Sprache ${sprache}: der Text am Häkchen beginnt mit dem Widerrufs-Wortlaut, ist aber: ${JSON.stringify(text)}`);
      const widerrufFelder = [...felder.keys()].filter((feld) => feld.includes("widerruf_beginn"));
      assert.deepEqual(widerrufFelder, [], "die Session trägt keine Widerrufs-Metadaten");
    });
  });
}

test("Hermes ist nur für Privatkunden: die Bezahlseite fragt weder USt-IdNr. noch Firmennamen ab", async () => {
  await mitApp("ohne_abo", async (app, stripe) => {
    const res = await bezahlen(app, { plan: "starter", sprache: "de" });
    assert.equal(res.status, 200, res.body);
    const firmenfelder = [...einzigeSession(stripe).keys()].filter((feld) => /^(tax_id_collection|name_collection|custom_fields)/.test(feld));
    assert.deepEqual(firmenfelder, [], "kein Feld auf der Bezahlseite lädt Firmen zum Kauf ein");
  });
});

const NUR_PRIVAT_JE_SPRACHE = [
  ["de", /privat.*nicht für ein Unternehmen/],
  ["en", /private.*not for a business/],
];

for (const [sprache, nurPrivat] of NUR_PRIVAT_JE_SPRACHE) {
  test(`Bezahlseite in Sprache ${sprache}: mit dem Pflicht-Häkchen bestätigt der Kunde, dass er Hermes nur privat nutzt`, async () => {
    await mitApp("ohne_abo", async (app, stripe) => {
      const res = await bezahlen(app, { plan: "starter", sprache });
      assert.equal(res.status, 200, res.body);
      const felder = einzigeSession(stripe);
      assert.equal(felder.get("consent_collection[terms_of_service]"), "required", "ohne Häkchen kein Kauf");
      assert.match(felder.get("custom_text[terms_of_service_acceptance][message]") ?? "", nurPrivat);
    });
  });
}

const AGB_JE_SPRACHE = [
  ["de", "](https://sundartha.com/agb)"],
  ["en", "](https://sundartha.com/legal/terms)"],
];

for (const [sprache, link] of AGB_JE_SPRACHE) {
  test(`Bezahlseite in Sprache ${sprache}: das Pflicht-Häkchen verlinkt die AGB in dieser Sprache`, async () => {
    await mitApp("ohne_abo", async (app, stripe) => {
      const res = await bezahlen(app, { plan: "starter", sprache });
      assert.equal(res.status, 200, res.body);
      const text = einzigeSession(stripe).get("custom_text[terms_of_service_acceptance][message]") ?? "";
      assert.ok(text.includes(link), `der eigene Text ersetzt bei Stripe den Standardsatz zu den AGB, der Link fehlt aber: ${text}`);
      assert.ok(text.length <= 1200, `Stripe nimmt höchstens 1200 Zeichen an, es sind ${text.length}`);
    });
  });
}

for (const zustand of ["aktiv", "zahlung_offen"]) {
  test(`Kunde mit laufendem Abo (${zustand}) klickt Abonnieren: Kundenportal statt zweiter Checkout-Session`, async () => {
    await mitApp(zustand, async (app, stripe) => {
      const res = await bezahlen(app, { plan: "starter", widerrufBeginn: true, sprache: "de" });
      assert.equal(res.status, 200, `Zustand ${zustand}: die Antwort führt ins Kundenportal statt 409, ist aber ${res.status} ${res.body}`);
      assert.deepEqual(JSON.parse(res.body), { url: PORTAL_URL });
      assert.equal(angelegteSessions(stripe).length, 0, "bei laufendem Abo entsteht keine Checkout-Session");
      const portal = aufrufeAn(stripe, PORTAL_PFAD);
      assert.equal(portal.length, 1, "genau eine Kundenportal-Sitzung");
      assert.equal(portal[0].methode, "POST");
      assert.equal(portal[0].felder.get("customer"), CUSTOMER);
    });
  });
}

test("Zahlungsstatus: numberSetupFeeCents ist 200 aus dem Katalog, nicht aus der alten Einstellung", async () => {
  await mitApp("ohne_abo", async (app) => {
    const res = await request("GET", `${app.base}/api/self-service/billing/status`, { cookie: app.cookie });
    assert.equal(res.status, 200, res.body);
    assert.equal(JSON.parse(res.body).numberSetupFeeCents, EINRICHTUNG_RUFNUMMER_CENT, "der Betrag der Einrichtung Rufnummer kommt aus dem Katalog");
  });
});

test("Neukunde wählt Starter, aber der Preis Einrichtung Rufnummer ist nicht eingestellt: 500 setup_price_unconfigured ohne Checkout-Session", async () => {
  await mitApp(
    "ohne_abo",
    async (app, stripe) => {
      const res = await bezahlen(app, { plan: "starter", sprache: "de" });
      assert.equal(res.status, 500, `ohne Preis Einrichtung Rufnummer lehnt Hermes ab, ist aber ${res.status} ${res.body}`);
      assert.deepEqual(JSON.parse(res.body), { error: "setup_price_unconfigured" }, "die Antwort nennt den fehlenden Preis Einrichtung Rufnummer");
      assert.equal(aufrufeAn(stripe, CHECKOUT_PFAD).length, 0, "ohne Preis Einrichtung Rufnummer entsteht keine Checkout-Session");
      assert.equal(aufrufeAn(stripe, PORTAL_PFAD).length, 0, "ohne Preis Einrichtung Rufnummer kein Kundenportal");
    },
    { stripeNumberSetupPriceId: "" },
  );
});
