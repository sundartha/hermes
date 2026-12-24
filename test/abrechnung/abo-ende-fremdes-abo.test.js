import { test, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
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
const ALARM_NUMMER = "+491700000099";

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgTestStore, legeNummernAn, withStripeStub, nummernFreigabe, runNummernAbgleich;

before(async () => {
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgTestStore, legeNummernAn }, { nummernFreigabe, runNummernAbgleich }] =
    await importNachUmgebung(
      { VOICE_TARIFF_DEFAULT_CENTS: "6" },
      () => import("../../src/config.ts"),
      () => import("../../src/wiring/web-login.js"),
      () => import("../../src/app.js"),
      () => import("../../src/kundenkonto/web-auth.js"),
      () => import("../pg-helpers.js"),
      () => import("../../src/nummern/eingang.ts"),
    );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeStarterPriceId: "price_starter_abo_plan",
    stripeBusinessPriceId: "price_business_abo_plan",
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  config.auth.sessionSecret = WEB_SITZUNGS_GEHEIMNIS;
  config.billing.platformAlertSmsTo = ALARM_NUMMER;
  withStripeStub = makeStripeStub(config, STRIPE_SCHLUESSEL);
});

async function kundeOhneAbo(store, runner) {
  store.load().tenants.push({
    id: KUNDE_TENANT,
    status: "suspended",
    firstName: "Kunde",
    ownerName: "Kunde Abo",
    idpSubject: KUNDE_SUB,
  });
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

async function hermesStarten({ store, runner, protokoll, messaging }) {
  const app = express();
  installGlobalMiddleware({ app, config });
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config,
    store,
    audit: (action, _req, detail) => protokoll.push([action, detail]),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging,
    nummern: { freigabe: nummernFreigabe, abgleich: runNummernAbgleich },
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return { basis: `${LOKAL}${server.address().port}`, schliessen: () => new Promise((zu) => server.close(zu)) };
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

function mitCookieHolen(basis, pfad, cookie) {
  const ziel = new URL(`${basis}${pfad}`);
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist(
      { hostname: ziel.hostname, port: ziel.port, path: ziel.pathname, method: "GET", headers: { Cookie: cookie } },
      (antwort) => {
        antwort.resume();
        antwort.on("end", () => fertig({ status: antwort.statusCode }));
      },
    );
    anfrage.on("error", scheitern);
    anfrage.end();
  });
}

function nummerVergeben(store) {
  return legeNummernAn(store, {
    numbers: [{ id: "n_ende", tenantId: KUNDE_TENANT, status: "active", provider: "telnyx", providerNumberId: "ext_ende" }],
  });
}

const nummernstatus = (h, id) =>
  h.runner.withClient(async (c) => {
    const { rows } = await c.query("SELECT status FROM number WHERE id = $1", [id]);
    return rows[0]?.status;
  });

const ALT = "sub_ende_alt";
const NEU = "sub_ende_neu";

const stripeAbo = (id, status, { kuendigungZumPeriodenende = false } = {}) => ({
  id,
  object: "subscription",
  customer: STRIPE_KUNDE,
  status,
  cancel_at_period_end: kuendigungZumPeriodenende,
  cancel_at: null,
  items: { object: "list", data: [{ id: `si_${id}`, price: { id: "price_starter_abo_plan" } }] },
});

const stripeMitAbos = (liste) => async (url, optionen = {}) => {
  const ziel = new URL(String(url));
  if (ziel.pathname === "/v1/subscriptions" && (optionen.method ?? "GET") === "GET")
    return Response.json({ object: "list", data: liste, has_more: false });
  return new Response("{}", { status: 404 });
};

function mitHermes(liste, fn) {
  return withStripeStub(stripeMitAbos(liste), async () => {
    const { store, runner } = await makePgTestStore();
    const protokoll = [];
    const messaging = () => ({ sendSms: async () => {} });
    const { accounts, cookie } = await kundeOhneAbo(store, runner);
    const { basis, schliessen } = await hermesStarten({ store, runner, protokoll, messaging });
    try {
      return await fn({ store, runner, accounts, cookie, protokoll, sende: (ereignis) => signiertSenden(basis, ereignis), holeMitSitzung: (pfad) => mitCookieHolen(basis, pfad, cookie) });
    } finally {
      await schliessen();
    }
  });
}

async function aktivMit(h, gespeichert) {
  await h.accounts.setStatus(KUNDE_TENANT, "active");
  const patch = { cancelAtPeriodEnd: true, planSlug: "starter" };
  if (gespeichert) patch.subscriptionId = gespeichert;
  await h.store.setTenantSubscription(KUNDE_TENANT, patch);
}

function ereignis(typ, object) {
  return {
    id: `evt_ende_${crypto.randomUUID()}`,
    type: typ,
    created: Math.floor(Date.now() / MS_PER_S),
    data: { object: { customer: STRIPE_KUNDE, metadata: { tenant_ref: KUNDE_TENANT }, ...object } },
  };
}

const geloescht = (kennung) => ereignis("customer.subscription.deleted", { id: kennung, status: "canceled" });
const zahlungFehlt = (kennung) => ereignis("invoice.payment_failed", kennung ? { subscription: kennung } : {});
const status = (h) =>
  h.runner.withClient(async (c) => {
    const { rows } = await c.query("SELECT status FROM tenant WHERE id = $1", [KUNDE_TENANT]);
    return rows[0].status;
  });

const ALTES_BEENDET_NEUES_LAEUFT = [stripeAbo(ALT, "canceled"), stripeAbo(NEU, "active", { kuendigungZumPeriodenende: true })];

test("Ende eines alten Abos sperrt den Tenant mit anderem gespeicherten Abo nicht", async () => {
  await mitHermes(ALTES_BEENDET_NEUES_LAEUFT, async (h) => {
    await aktivMit(h, NEU);
    await nummerVergeben(h.store);
    assert.equal((await h.holeMitSitzung("/api/self-service/state")).status, 200);
    assert.equal((await h.sende(geloescht(ALT))).status, 200);
    assert.equal(await status(h), "active");
    assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).subscriptionId, NEU);
    assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).cancelAtPeriodEnd, true);
    assert.equal((await h.holeMitSitzung("/api/self-service/state")).status, 200);
    assert.equal(await nummernstatus(h, "n_ende"), "active", "die Nummer bleibt vergeben");
    const zustand = h.store.load();
    assert.equal((await h.store.contractEndCleanupPending(KUNDE_TENANT)).numberReleasePending, false);
    assert.equal(zustand.tenants.find((t) => t.id === KUNDE_TENANT).numberReleasePending, undefined);
  });
});

test("Ende des gespeicherten Abos sperrt und behaelt die Kennung in der Kopie", async () => {
  await mitHermes([stripeAbo(ALT, "canceled")], async (h) => {
    await aktivMit(h, ALT);
    assert.equal((await h.sende(geloescht(ALT))).status, 200);
    assert.equal(await status(h), "suspended");
    assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).subscriptionId, ALT, "die Kopie behält die Kennung des beendeten Abos");
  });
});

const ABO_FELDER_DER_KOPIE = [
  "kycLevel", "suspendedAt", "stripeCustomerId", "stripePaymentMethodId", "stripePaymentMethodType",
  "stripeSubscriptionId", "stripePlanSlug", "stripeCurrentPeriodEnd", "stripeCurrentPeriodStart",
  "stripeNumberSetupFeeExempt", "stripeCancelAtPeriodEnd", "stripeAboZustand", "stripeEndetAm",
  "numberReleasePending", "cancellationMailPending", "cancellationMailReceivedAt", "cancellationMailLanguage",
];

test("Kriterium 8a: nach einer Stripe-Meldung steht das Abo nur in der Kundenzeile, das Kunden-Objekt im Speicher trägt keine Abo-Felder", async () => {
  await mitHermes([stripeAbo(ALT, "canceled")], async (h) => {
    await aktivMit(h, ALT);
    assert.equal((await h.sende(geloescht(ALT))).status, 200);
    assert.equal(await status(h), "suspended");
    assert.ok(await h.store.tenantSuspendedAt(KUNDE_TENANT), "die Sperre steht in der Kundenzeile");
    const { tenants } = h.store.load();
    const objekt = tenants.find((t) => t.id === KUNDE_TENANT);
    const gefunden = ABO_FELDER_DER_KOPIE.filter((feld) => Object.hasOwn(objekt, feld));
    assert.deepEqual(gefunden, [], "das Kunden-Objekt im Speicher trägt noch eine Kopie von Abo, Stripe, KYC, Sperre oder Vermerk");
  });
});

test("Ende eines Abos bei leerer gespeicherter Kennung sperrt nicht, denn das Ende gilt nur für das Abo der Kopie", async () => {
  await mitHermes([stripeAbo(ALT, "canceled")], async (h) => {
    await aktivMit(h, null);
    assert.equal((await h.sende(geloescht(ALT))).status, 200);
    assert.equal(await status(h), "active", "ohne Kennung in der Kopie wird kein Konto gesperrt");
  });
});

test("fehlgeschlagene Zahlung eines alten Abos sperrt den Tenant mit anderem gespeicherten Abo nicht", async () => {
  await mitHermes(ALTES_BEENDET_NEUES_LAEUFT, async (h) => {
    await aktivMit(h, NEU);
    assert.equal((await h.sende(zahlungFehlt(ALT))).status, 200);
    assert.equal(await status(h), "active");
    assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).subscriptionId, NEU);
  });
});

test("fehlgeschlagene Zahlung ohne Abo-Kennung ergibt zahlung_offen, laesst den Tenant aktiv und behaelt die Kennung", async () => {
  await mitHermes([stripeAbo(NEU, "past_due")], async (h) => {
    await aktivMit(h, NEU);
    assert.equal((await h.sende(zahlungFehlt(null))).status, 200);
    assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).zustand, "zahlung_offen", "Kopie hat den Zustand zahlung_offen");
    assert.equal(await status(h), "active", "das Login bleibt, die Sperre kommt aus der Kopie");
    assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).subscriptionId, NEU);
  });
});
