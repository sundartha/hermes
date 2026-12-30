import { test, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import { stripeKundenWarteschlangeFuer } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const KUNDE_SUB = "abo-plan-kunde";
const KUNDE_TENANT = `t_${KUNDE_SUB}`;
const KUNDE_MAIL = "kunde@abo-plan.invalid";
const STRIPE_KUNDE = "cus_abo_plan";
const STRIPE_KARTE = "pm_abo_plan";
const STRIPE_SCHLUESSEL = "sk_test_abo_plan";
const WEBHOOK_PFAD = "/webhooks/stripe";
const LOKAL = "http://127.0.0.1:";
const SITZUNG_DAUER_S = 3600;
const MS_PER_S = 1000;
const METADATUM = /^metadata\[(.+)\]$/;
const PREIS_OHNE_TARIF = "price_gold_abo_plan";

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgTestStore, withStripeStub;

before(async () => {
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgTestStore }] =
    await importNachUmgebung(
      { VOICE_TARIFF_DEFAULT_CENTS: "6" },
      () => import("../../src/config.ts"),
      () => import("../../src/wiring/web-login.js"),
      () => import("../../src/app.js"),
      () => import("../../src/kundenkonto/web-auth.js"),
      () => import("../pg-helpers.js"),
    );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeStarterPriceId: "price_starter_abo_plan",
    stripeBusinessPriceId: "price_business_abo_plan",
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  config.auth.sessionSecret = WEB_SITZUNGS_GEHEIMNIS;
  withStripeStub = makeStripeStub(config, STRIPE_SCHLUESSEL);
});

function metadatenAus(aboAnlage) {
  const felder = [...aboAnlage].filter(([schluessel]) => METADATUM.test(schluessel));
  return Object.fromEntries(felder.map(([schluessel, wert]) => [schluessel.match(METADATUM)[1], wert]));
}

function stripeMitAbgerissenerAntwort() {
  const aboKennung = `sub_abo_plan_${crypto.randomUUID()}`;
  const aboAnlagen = [];
  const aufgezeichneteMetadaten = () => {
    if (aboAnlagen.length !== 1) throw new Error(`Testaufbau: ${aboAnlagen.length} Abo-Anlagen bei Stripe statt 1`);
    return metadatenAus(aboAnlagen[0]);
  };
  const abrufen = async (url, optionen = {}) => {
    const ziel = String(url);
    const abos = `${config.billing.stripeApiBase}/v1/subscriptions`;
    if (ziel === abos && optionen.method === "POST") {
      aboAnlagen.push(new URLSearchParams(String(optionen.body)));
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
    }
    if (ziel.startsWith(`${abos}?`) && (optionen.method ?? "GET") === "GET") {
      const preis = aboAnlagen.length === 1 ? aboAnlagen[0].get("items[0][price]") : PREIS_OHNE_TARIF;
      const posten = { object: "list", data: [{ id: `si_${aboKennung}`, price: { id: preis } }] };
      const abo = { id: aboKennung, object: "subscription", customer: STRIPE_KUNDE, status: "active", cancel_at_period_end: false, items: posten };
      return Response.json({ object: "list", data: [abo], has_more: false });
    }
    if (ziel.startsWith(`${abos}/${aboKennung}`)) {
      const abo = { id: aboKennung, status: "active", cancel_at_period_end: false, latest_invoice: { total: 1900 } };
      return Response.json({ ...abo, metadata: aufgezeichneteMetadaten() });
    }
    return new Response("{}", { status: 404 });
  };
  return { aboKennung, abrufen, aboAnlagen, aufgezeichneteMetadaten };
}

async function kundeOhneAbo(store, runner) {
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: KUNDE_SUB, email: KUNDE_MAIL });
  if (tenantId !== KUNDE_TENANT) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${KUNDE_TENANT}`);
  await store.setTenantStripe(KUNDE_TENANT, { customerId: STRIPE_KUNDE, paymentMethodId: STRIPE_KARTE });
  const sitzung = await webAuth.makeSessions(runner).create({
    sub: KUNDE_SUB,
    tenantId: KUNDE_TENANT,
    ttlSeconds: SITZUNG_DAUER_S,
  });
  const cookie = `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(sitzung.id, WEB_SITZUNGS_GEHEIMNIS))}`;
  return { accounts, cookie };
}

async function hermesStarten({ store, runner, protokoll }) {
  const app = express();
  installGlobalMiddleware({ app, config });
  const mitWarteschlange = await stripeKundenWarteschlangeFuer(wireWebLogin);
  const { arbeiteStripeKundenAb } = await mitWarteschlange({
    sendeAlarm: () => {},
    app,
    config,
    store,
    audit: (action, _req, detail) => protokoll.push([action, detail]),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return { basis: `${LOKAL}${server.address().port}`, arbeiteStripeKundenAb, schliessen: () => new Promise((zu) => server.close(zu)) };
}

function signiertSenden(basis, ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(Date.now() / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const ziel = new URL(`${basis}${WEBHOOK_PFAD}`);
  return new Promise((fertig, scheitern) => {
    const kopf = {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(rumpf),
      "Stripe-Signature": `t=${zeit},v1=${mac}`,
    };
    const anfrage = anfrageMitFrist(
      { hostname: ziel.hostname, port: ziel.port, path: ziel.pathname, method: "POST", headers: kopf },
      (antwort) => {
        antwort.resume();
        antwort.on("end", () => fertig({ status: antwort.statusCode }));
      },
    );
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

function mitHermes(fn) {
  const stripe = stripeMitAbgerissenerAntwort();
  return withStripeStub(stripe.abrufen, async () => {
    const { store, runner } = await makePgTestStore();
    const protokoll = [];
    const { accounts } = await kundeOhneAbo(store, runner);
    const { basis, arbeiteStripeKundenAb, schliessen } = await hermesStarten({ store, runner, protokoll });
    const sendeSigniert = async (ereignis) => {
      const antwort = await signiertSenden(basis, ereignis);
      await arbeiteStripeKundenAb();
      return antwort;
    };
    try {
      return await fn({ store, accounts, protokoll, stripe, sendeSigniert });
    } finally {
      await schliessen();
    }
  });
}

function aboAngelegt(aboKennung, metadata) {
  return {
    id: `evt_abo_plan_${crypto.randomUUID()}`,
    type: "customer.subscription.created",
    created: Math.floor(Date.now() / MS_PER_S),
    data: { object: { id: aboKennung, status: "active", customer: STRIPE_KUNDE, metadata } },
  };
}

test("[NIE2] signiertes created, zu dem Stripe einen Preis ohne Tarif liefert, setzt keinen Plan und schaltet nicht frei", async () => {
  await mitHermes(async ({ store, accounts, stripe, sendeSigniert }) => {
    const webhook = await sendeSigniert(aboAngelegt(stripe.aboKennung, { tenant_ref: KUNDE_TENANT, plan_slug: "starter" }));
    assert.equal(webhook.status, 200);
    assert.equal((await store.tenantSubscription(KUNDE_TENANT)).planSlug, null);
    assert.equal((await store.tenantSubscription(KUNDE_TENANT)).subscriptionId, null);
    assert.equal((await accounts.resolve(KUNDE_SUB)).status, "suspended", "Mandant bleibt gesperrt");
  });
});
