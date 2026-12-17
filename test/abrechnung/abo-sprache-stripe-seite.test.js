import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_LESEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME } from "../../src/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";

const KUNDE = "cus_abo_sprache";
const basis = webLoginBasisKonfiguration("https://api.workos.test");
const KONFIGURATION = {
  ...basis,
  tenancy: { selfServiceEnabled: true, multiTenant: true },
  auth: { ...basis.auth, devLoginEnabled: true },
  billing: {
    paymentEnabled: true,
    stripeStarterPriceId: "price_starter",
    stripeBusinessPriceId: "price_business",
    paymentCurrency: "eur",
    stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
    stripeCustomerRetryDelayMs: 0,
  },
  provisioning: { provisioningCountry: "DE" },
};

const withStripeStub = makeStripeStub(config, STRIPE_LESEN_SCHLUESSEL);
const ZUSTIMMUNG_FELD = "custom_text[terms_of_service_acceptance][message]";
const ZUSTIMMUNG_DE = "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt.";
const ZUSTIMMUNG_EN = "I expressly request that Sundartha begins providing the service before the withdrawal period expires.";

function zustimmungBeginntMit(body, wortlaut, fall) {
  const text = body.get(ZUSTIMMUNG_FELD) ?? "";
  assert.ok(text.startsWith(wortlaut), `${fall}: der Text am Pflicht-Häkchen steht in der Sprache der Seite, ist aber ${JSON.stringify(text)}`);
}

function stripeAntwort(url) {
  if (url.endsWith("/v1/customers")) return Response.json({ id: KUNDE });
  return Response.json({ id: "cs_sprache", url: "https://stripe.test/c/cs_sprache" });
}

async function starteServer() {
  const { store, runner } = await makePgTestStore();
  const app = express();
  app.use(express.json());
  await wireWebLogin({
    app,
    config: KONFIGURATION,
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((zu) => server.close(zu)),
  };
}

async function anmelden(base) {
  const res = await request("POST", `${base}/auth/dev-login`);
  const cookie = (res.cookies ?? []).find((zeile) => zeile.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.ok(cookie, `Testaufbau: Anmeldung ohne Sitzung (${res.status})`);
  return cookie.split(";")[0];
}

async function stripeAufrufe(body) {
  const aufrufe = [];
  const server = await starteServer();
  try {
    await withStripeStub(
      async (url, opts) => {
        aufrufe.push({ url: String(url), body: new URLSearchParams(opts.body) });
        return stripeAntwort(String(url));
      },
      async () => {
        const cookie = await anmelden(server.base);
        const res = await request("POST", `${server.base}/api/self-service/billing/setup-checkout`, { cookie, body });
        assert.equal(res.status, 200, res.body);
      },
    );
  } finally {
    await server.close();
  }
  return aufrufe;
}

function sessionKoerper(aufrufe) {
  const sessions = aufrufe.filter((aufruf) => aufruf.url.endsWith("/v1/checkout/sessions"));
  assert.equal(sessions.length, 1, "genau eine Checkout-Session bei Stripe");
  return sessions[0].body;
}

function ohneSpracheAmKunden(aufrufe) {
  assert.ok(aufrufe.some(({ url }) => url.endsWith("/v1/customers")), "der Stripe-Kunde wird in diesem Ablauf angelegt");
  for (const { url, body } of aufrufe) {
    const felder = [...body.keys()].filter((feld) => feld.startsWith("preferred_locales"));
    assert.deepEqual(felder, [], `kein preferred_locales an ${url}`);
  }
}

test("Abo auf der englischen Seite: Stripe-Seite englisch, Text am Pflicht-Häkchen englisch", async () => {
  const aufrufe = await stripeAufrufe({ plan: "starter", widerrufBeginn: true, sprache: "en" });
  const body = sessionKoerper(aufrufe);
  assert.equal(body.get("mode"), "subscription");
  assert.equal(body.get("locale"), "en", "Stripe-Seite in der Sprache der Seite");
  zustimmungBeginntMit(body, ZUSTIMMUNG_EN, "Sprache en");
  ohneSpracheAmKunden(aufrufe);
});

test("Abo auf der deutschen Seite: de, DE und de-AT ergeben die deutsche Stripe-Seite und den deutschen Text am Häkchen", async () => {
  for (const sprache of ["de", "DE", "de-AT"]) {
    const aufrufe = await stripeAufrufe({ plan: "starter", widerrufBeginn: true, sprache });
    const body = sessionKoerper(aufrufe);
    assert.equal(body.get("locale"), "de", `Sprache ${sprache}: Stripe-Seite deutsch`);
    zustimmungBeginntMit(body, ZUSTIMMUNG_DE, `Sprache ${sprache}`);
    ohneSpracheAmKunden(aufrufe);
  }
});

test("Abo ohne oder mit fremder Sprache: Stripe-Seite und Text am Häkchen en, kein fremder Text", async () => {
  for (const sprache of [undefined, "fr", 1, "", "en-GB"]) {
    const aufrufe = await stripeAufrufe({ plan: "starter", widerrufBeginn: true, sprache });
    const body = sessionKoerper(aufrufe);
    assert.equal(body.get("locale"), "en", `Sprache ${JSON.stringify(sprache)}: Stripe-Seite englisch`);
    zustimmungBeginntMit(body, ZUSTIMMUNG_EN, `Sprache ${JSON.stringify(sprache)}`);
    ohneSpracheAmKunden(aufrufe);
  }
});

test("Karte ohne Tarif: Setup-Seite in der Sprache der Seite, ohne Körper oder mit fremder Sprache en", async () => {
  const faelle = [
    [{ sprache: "de" }, "de"],
    [{ sprache: "en" }, "en"],
    [undefined, "en"],
    [{ sprache: "fr" }, "en"],
  ];
  for (const [body, locale] of faelle) {
    const aufrufe = await stripeAufrufe(body);
    const koerper = sessionKoerper(aufrufe);
    assert.equal(koerper.get("mode"), "setup");
    assert.equal(koerper.get("locale"), locale, `Körper ${JSON.stringify(body)}: locale ${locale}`);
    ohneSpracheAmKunden(aufrufe);
  }
});
