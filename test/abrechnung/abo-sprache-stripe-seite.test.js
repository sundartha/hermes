import assert from "node:assert/strict";
import { test } from "node:test";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { makeStripeStub } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { STRIPE_LESEN_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/stripe.ts";

const SUB = "sub-abo-sprache";
const TENANT = "t_sub-abo-sprache";
const CUSTOMER = "cus_abo_sprache";
const CONFIG = {
  paymentEnabled: true,
  publicUrl: "https://test.local",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeCustomerRetryDelayMs: 0,
};

const withStripeStub = makeStripeStub(config, STRIPE_LESEN_SCHLUESSEL);

const sessionAntwort = () => ({
  ok: true,
  status: 200,
  json: async () => ({ id: "cs_sprache", url: "https://stripe.test/c/cs_sprache" }),
});

async function stripeAufrufe(body) {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: TENANT, status: "active", idpSubject: SUB });
  store.setTenantStripe(TENANT, { customerId: CUSTOMER });
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub: SUB,
    tenantId: TENANT,
    email: "sprache@kunde.de",
    audit: () => {},
    config: withConfigNamespaces(CONFIG),
    billing: stripeBilling,
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
  });
  const aufrufe = [];
  try {
    await withStripeStub(
      async (url, opts) => {
        aufrufe.push({ url: String(url), body: new URLSearchParams(opts.body) });
        return sessionAntwort();
      },
      async () => {
        const res = await request("POST", `${app.base}/api/self-service/billing/setup-checkout`, { cookie: app.cookie, body });
        assert.equal(res.status, 200, res.body);
      },
    );
  } finally {
    await app.close();
  }
  return aufrufe;
}

function sessionKoerper(aufrufe) {
  const sessions = aufrufe.filter((aufruf) => aufruf.url.endsWith("/v1/checkout/sessions"));
  assert.equal(sessions.length, 1, "genau eine Checkout-Session bei Stripe");
  return sessions[0].body;
}

function ohneSpracheAmKunden(aufrufe) {
  for (const { url, body } of aufrufe) {
    const felder = [...body.keys()].filter((feld) => feld.startsWith("preferred_locales"));
    assert.deepEqual(felder, [], `kein preferred_locales an ${url}`);
  }
}

test("Abo auf der englischen Seite: Stripe-Seite englisch, Textfassung mit en an Session und Abo", async () => {
  const aufrufe = await stripeAufrufe({ plan: "starter", widerrufBeginn: true, sprache: "en" });
  const body = sessionKoerper(aufrufe);
  assert.equal(body.get("mode"), "subscription");
  assert.equal(body.get("locale"), "en", "Stripe-Seite in der Sprache der Seite");
  assert.equal(body.get("metadata[widerruf_beginn_text]"), "widerruf-beginn-v1-en", "Textfassung mit Sprache an der Session");
  assert.equal(body.get("subscription_data[metadata][widerruf_beginn_text]"), "widerruf-beginn-v1-en", "Textfassung mit Sprache am Abo");
  ohneSpracheAmKunden(aufrufe);
});

test("Abo auf der deutschen Seite: de, DE und de-AT ergeben die deutsche Stripe-Seite und Textfassung", async () => {
  for (const sprache of ["de", "DE", "de-AT"]) {
    const aufrufe = await stripeAufrufe({ plan: "starter", widerrufBeginn: true, sprache });
    const body = sessionKoerper(aufrufe);
    assert.equal(body.get("locale"), "de", `Sprache ${sprache}: Stripe-Seite deutsch`);
    assert.equal(body.get("metadata[widerruf_beginn_text]"), "widerruf-beginn-v1-de", `Sprache ${sprache}: Session`);
    assert.equal(body.get("subscription_data[metadata][widerruf_beginn_text]"), "widerruf-beginn-v1-de", `Sprache ${sprache}: Abo`);
    ohneSpracheAmKunden(aufrufe);
  }
});

test("Abo ohne oder mit fremder Sprache: Stripe-Seite und Textfassung en, kein fremder Text", async () => {
  for (const sprache of [undefined, "fr", 1, "", "en-GB"]) {
    const aufrufe = await stripeAufrufe({ plan: "starter", widerrufBeginn: true, sprache });
    const body = sessionKoerper(aufrufe);
    assert.equal(body.get("locale"), "en", `Sprache ${JSON.stringify(sprache)}: Stripe-Seite englisch`);
    assert.equal(body.get("metadata[widerruf_beginn_text]"), "widerruf-beginn-v1-en", `Sprache ${JSON.stringify(sprache)}`);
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
