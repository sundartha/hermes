import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgStoreMitSperre, makePgTestStore, warteBis } from "../pg-helpers.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { BREVO_ABO_MESSUNG_SCHLUESSEL, STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { PERIODE, stripeAbo } from "./abo-abgleich-mit-liste.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { installGlobalMiddleware } from "../../src/app.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";

const SUB = "sub-kuendigung-sprache";
export const TENANT = "t_sub-kuendigung-sprache";
const ACCOUNT_EMAIL = "kunde@kuendigung-sprache.invalid";
const PUBLIC_URL = "https://kuendigung-sprache.example";
const ABO = "sub_kuendigung_sprache";
const STRIPE_KUNDE = "cus_kuendigung_sprache";
const WEBHOOK_PFAD = "/webhooks/stripe";
const ABO_METADATEN = "subscription_data[metadata][";
export const PLAN_SLUG = "starter";
const ALTES_PERIODENENDE = 1893456000;
export const NEUES_PERIODENENDE = 1896134400;
const MS_PER_SECOND = 1000;
export const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_ANBIETER_WEG = 503;
const STRIPE_ORIGIN = "https://api.stripe.test";
const BREVO_ORIGIN = "https://api.brevo.com";

const OFFENE_KUNDENMAIL_SQL =
  "SELECT 1 FROM kundenmail WHERE tenant_id = $1 AND freigegeben_at IS NOT NULL AND versendet_at IS NULL AND entfallen_at IS NULL";

const mitStripe = makeStripeStub(config, STRIPE_LESEN_SCHLUESSEL);

function konfiguration() {
  const basis = webLoginBasisKonfiguration("https://api.workos.test");
  return {
    ...basis,
    tenancy: { selfServiceEnabled: true, multiTenant: true },
    auth: { ...basis.auth, devLoginEnabled: true, workosManagementApiKey: "" },
    server: { ...basis.server, publicUrl: PUBLIC_URL },
    billing: {
      paymentEnabled: true,
      stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
      stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
      stripeStarterPriceId: "price_starter",
      stripeBusinessPriceId: "price_business",
      paymentCurrency: "eur",
      stripeCustomerRetryDelayMs: 0,
      stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
    },
    provisioning: { provisioningCountry: "DE" },
    mail: { smtpHost: "", brevoApiBase: BREVO_ORIGIN, brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL, mailFrom: "absender@example.test" },
  };
}

function aboBeiStripe(metadatenFeld) {
  const abo = stripeAbo({ id: ABO, preis: "price_starter", ende: NEUES_PERIODENENDE, kuendigungZumEnde: true });
  return { ...abo, customer: STRIPE_KUNDE, ...metadatenFeld };
}

function metadatenDesCheckouts(koerper) {
  const metadata = {};
  for (const [feld, wert] of koerper) {
    if (feld.startsWith(ABO_METADATEN)) metadata[feld.slice(ABO_METADATEN.length, -1)] = wert;
  }
  return metadata;
}

function stripeAntwort(zustand, ziel, optionen) {
  const methode = optionen.method ?? "GET";
  if (methode === "GET" && ziel.pathname === "/v1/subscriptions") {
    return Response.json({ object: "list", data: zustand.abos, has_more: false });
  }
  if (methode === "GET" && ziel.pathname === "/v1/checkout/sessions") return Response.json({ object: "list", data: [], has_more: false });
  if (methode === "POST" && ziel.pathname === "/v1/checkout/sessions") {
    zustand.checkouts.push(new URLSearchParams(String(optionen.body)));
    return Response.json({ id: "cs_kuendigung_sprache", client_secret: "cs_kuendigung_sprache_secret_erfunden" });
  }
  return Response.json({}, { status: HTTP_NICHT_GEFUNDEN });
}

function anbieter(echtesFetch) {
  const zustand = { erreichbar: true, abos: [], checkouts: [] };
  const brevo = {
    mails: [],
    faelltAus: () => (zustand.erreichbar = false),
    istZurueck: () => (zustand.erreichbar = true),
  };
  const fetch = async (adresse, optionen = {}) => {
    const ziel = new URL(String(adresse));
    if (ziel.origin === BREVO_ORIGIN) {
      if (!zustand.erreichbar) return Response.json({}, { status: HTTP_ANBIETER_WEG });
      const koerper = JSON.parse(optionen.body);
      brevo.mails.push({ subject: koerper.subject, text: koerper.textContent });
      return Response.json({}, { status: HTTP_CREATED });
    }
    if (ziel.origin === STRIPE_ORIGIN) return stripeAntwort(zustand, ziel, optionen);
    return echtesFetch(adresse, optionen);
  };
  const stripe = { setzeAbos: (liste) => (zustand.abos = liste), checkouts: zustand.checkouts };
  return { brevo, stripe, fetch };
}

function beobachteterRunner(runner, aenderungen) {
  return {
    ...runner,
    withClient: async (fn) => {
      try {
        return await runner.withClient(fn);
      } finally {
        aenderungen.emit("aenderung", "datenbank");
      }
    },
  };
}

async function starte(t, { store, runner, aenderungen }) {
  const laeufe = new Map();
  const app = express();
  installGlobalMiddleware({ app, config });
  const verdrahtet = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => beobachteterRunner(runner, aenderungen),
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => laeufe.set(name, lauf) },
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  t.after(() => new Promise((zu) => server.close(zu)));
  return { ...verdrahtet, laeufe, base: `http://127.0.0.1:${server.address().port}` };
}

async function anmelden(base, accounts) {
  const res = await request("POST", `${base}/auth/dev-login`, { body: { sub: SUB, email: ACCOUNT_EMAIL } });
  const cookie = (res.cookies ?? []).find((zeile) => zeile.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.ok(cookie, `Testaufbau: Anmeldung ohne Sitzung (${res.status})`);
  await accounts.setStatus(TENANT, "active");
  return cookie.split(";")[0];
}

async function signiertMelden(base) {
  const rumpf = JSON.stringify({
    id: `evt_kuendigung_sprache_${crypto.randomUUID()}`,
    type: "customer.subscription.updated",
    created: PERIODE.beginn,
    data: { object: { object: "subscription", id: ABO, customer: STRIPE_KUNDE } },
  });
  const zeit = Math.floor(jetztMs() / MS_PER_SECOND);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const antwort = await abrufMitFrist(`${base}${WEBHOOK_PFAD}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${zeit},v1=${mac}` },
    body: rumpf,
  });
  await antwort.arrayBuffer();
  return { status: antwort.status };
}

export async function mitHermes(t, lauf) {
  const { brevo, stripe, fetch } = anbieter(globalThis.fetch);
  await mitStripe(fetch, async () => {
    const { store, db, runner } = await makePgTestStore();
    const aenderungen = new EventEmitter();
    const verdrahtet = await starte(t, { store, runner, aenderungen });
    const { base, accounts } = verdrahtet;
    await makeAccounts(runner).upsertOnFirstLogin({ sub: SUB, email: ACCOUNT_EMAIL });
    const cookie = await anmelden(base, accounts);
    await store.setTenantStripe(TENANT, { customerId: STRIPE_KUNDE });
    const kopieMitAbo = () =>
      store.setTenantSubscription(TENANT, { subscriptionId: ABO, planSlug: PLAN_SLUG, currentPeriodEnd: ALTES_PERIODENENDE });
    await kopieMitAbo();
    const kundenmailLaufMit = ({ zeitplaeneAnmelden, laeufe }) => {
      let angemeldet = null;
      return async () => {
        angemeldet ??= zeitplaeneAnmelden();
        await angemeldet;
        const lauf = laeufe.get("kundenmail");
        assert.ok(lauf, `der Zeitplan kundenmail ist angemeldet; angemeldet sind: ${[...laeufe.keys()].join(", ")}`);
        await lauf();
      };
    };
    const nachversandMit = (versuch) => async () => {
      await versuch();
      await warteBis(t, { quellen: [aenderungen] }, async () => (await db.query(OFFENE_KUNDENMAIL_SQL, [TENANT])).rows.length === 0);
    };
    const instanz = (laufender) => {
      const versuch = kundenmailLaufMit(laufender);
      return { versuch, nachversand: nachversandMit(versuch) };
    };
    const hauptinstanz = instanz(verdrahtet);
    await hauptinstanz.versuch();
    await lauf({
      store,
      brevo,
      kuendigen: (metadatenFeld) => {
        stripe.setzeAbos([aboBeiStripe(metadatenFeld)]);
        return signiertMelden(base);
      },
      abschliessen: async (koerper) => {
        await store.setTenantSubscription(TENANT, { subscriptionId: null, planSlug: null, currentPeriodEnd: null });
        const antwort = await request("POST", `${base}/api/self-service/billing/checkout-session`, { cookie, body: koerper });
        assert.equal(antwort.status, HTTP_OK, `Testaufbau: Checkout gescheitert (${antwort.status} ${antwort.body})`);
        assert.equal(stripe.checkouts.length, 1, "genau eine Checkout-Session bei Stripe");
        await kopieMitAbo();
        return metadatenDesCheckouts(stripe.checkouts[0]);
      },
      ...hauptinstanz,
      neustart: async () => {
        await store.schreibvorgaengeAbwarten();
        const neu = makePgStoreMitSperre(runner);
        await neu.init();
        t.after(() => Promise.allSettled([neu.schreibvorgaengeAbwarten()]));
        const neuVerdrahtet = await starte(t, { store: neu, runner, aenderungen });
        return { store: neu, ...instanz(neuVerdrahtet) };
      },
    });
  });
}
