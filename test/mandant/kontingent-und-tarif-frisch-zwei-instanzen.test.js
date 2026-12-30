import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeRouteMitVerarbeitung } from "../gemeinsam/stripe-route-mit-verarbeitung.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue, webAuth, webAuthAllowPending } from "../../src/kundenkonto/web-auth.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";

const ZEITGRENZE_MS = 20_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const SITZUNGS_GEHEIMNIS = "kontingent-frisch-sitzung-0123456789";
const SITZUNG_SEKUNDEN = 3600;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1000;
const STARTER = 30;
const BUSINESS = 120;

const ALTER_PERIODENBEGINN_ISO = "2026-01-01T00:00:00.000Z";
const GEBUCHT_IN_ALTER_PERIODE_ISO = "2026-01-10T10:00:00.000Z";
const NEUER_PERIODENBEGINN_ISO = "2026-02-01T00:00:00.000Z";
const GEBUCHT_IN_NEUER_PERIODE_ISO = "2026-02-02T10:00:00.000Z";
const sekunden = (iso) => Date.parse(iso) / MS_JE_SEKUNDE;

const STARTER_PREIS = "price_starter_kontingent_frisch";
const BUSINESS_PREIS = "price_business_kontingent_frisch";
const STRIPE_KONFIG = Object.freeze({
  paymentEnabled: true,
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: BUSINESS_PREIS,
  minutenJeTarif: KONTINGENT_JE_TARIF,
});
const PERIODENENDE_SEKUNDEN = sekunden("2026-03-01T00:00:00.000Z");

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const ABO_SETZEN = `UPDATE tenant SET stripe_plan_slug = $2, stripe_current_period_start = $3, abo_zustand = 'aktiv',
  kyc_level = 'card' WHERE id = $1`;
const EREIGNIS_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, NULL, $3, $4, 0, $5)`;

let laufendeNummer = 0;

async function oeffneSpeicher(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function minutenGebucht(db, { tenant, menge, occurredAt }) {
  laufendeNummer += 1;
  await db.query(MANDANT_SETZEN, [tenant]);
  await db.query(EREIGNIS_ANLEGEN, [`ue_kontingent_frisch_${laufendeNummer}`, tenant, USAGE_EVENT_KIND.VOICE_MINUTE, menge, occurredAt]);
}

async function kundeMitAbo({ plan, periodenbeginnIso, gebucht = [] }) {
  laufendeNummer += 1;
  const anmeldung = `kontingent-frisch-${laufendeNummer}`;
  const tenant = `t_${anmeldung}`;
  const { db, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: anmeldung, email: `${anmeldung}@kontingent.invalid` });
  await accounts.setStatus(tenant, "active");
  await db.query(MANDANT_SETZEN, [tenant]);
  await db.query(ABO_SETZEN, [tenant, plan, sekunden(periodenbeginnIso)]);
  for (const eintrag of gebucht) await minutenGebucht(db, { tenant, ...eintrag });
  const { id: sitzung } = await sessions.create({ sub: anmeldung, tenantId: tenant, ttlSeconds: SITZUNG_SEKUNDEN });
  const a = await oeffneSpeicher(runner);
  const b = await oeffneSpeicher(runner);
  return {
    db,
    tenant,
    a,
    b,
    anmeldung: { accounts, sessions, cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzung, SITZUNGS_GEHEIMNIS))}` },
  };
}

async function anzeigeServer(t, { store, tenant, anmeldung }) {
  const config = withConfigNamespaces({ paymentEnabled: true, publicUrl: "https://kontingent-frisch.invalid", minutenJeTarif: KONTINGENT_JE_TARIF });
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SITZUNGS_GEHEIMNIS, sessions: anmeldung.sessions, accounts: anmeldung.accounts }),
      webAuthPendingMw: webAuthAllowPending({ secret: SITZUNGS_GEHEIMNIS, sessions: anmeldung.sessions, accounts: anmeldung.accounts }),
      audit: () => {},
      config,
      billing: {},
      accounts: anmeldung.accounts,
      provision: async () => {},
    }),
  );
  const mandant = { requestTenant: () => tenant, requireTenant: () => tenant, tenantOwnsCall: () => true };
  app.use(makeReadRoutes({ store, config, audit: () => {}, tenant: mandant }));
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function kontingentAuf(basis, cookie) {
  const selbst = await request("GET", `${basis}/api/self-service/state`, { cookie });
  assert.equal(selbst.status, HTTP_OK, selbst.body);
  const zustand = await abrufMitFrist(`${basis}/api/state`);
  assert.equal(zustand.status, HTTP_OK);
  return { quota: JSON.parse(selbst.body).quota, prozent: (await zustand.json()).usage.planUsagePercent };
}

test("Wechselt A den Tarif von starter auf business, zeigt das Kontingent auf B sofort 120 Minuten: 12 gebucht, 108 frei, 10 %", GRENZE, async (t) => {
  const k = await kundeMitAbo({
    plan: "starter",
    periodenbeginnIso: ALTER_PERIODENBEGINN_ISO,
    gebucht: [{ menge: 12, occurredAt: GEBUCHT_IN_ALTER_PERIODE_ISO }],
  });
  const basisB = await anzeigeServer(t, { store: k.b, tenant: k.tenant, anmeldung: k.anmeldung });
  const vorher = await kontingentAuf(basisB, k.anmeldung.cookie);
  assert.deepEqual(vorher.quota, { includedMinutes: STARTER, usedMinutes: 12, remainingMinutes: STARTER - 12, exhausted: false }, "Ausgangslage: starter");

  await k.a.setTenantSubscription(k.tenant, { planSlug: "business" });

  const { quota, prozent } = await kontingentAuf(basisB, k.anmeldung.cookie);
  assert.deepEqual(
    quota,
    { includedMinutes: BUSINESS, usedMinutes: 12, remainingMinutes: BUSINESS - 12, exhausted: false },
    "B zeigt den Tarif, den A in die Datenbank geschrieben hat, nicht den aus seiner eigenen Kopie",
  );
  assert.equal(prozent, 10, "12 von 120 Minuten sind 10 %");
});

test("Beginnt auf A ein neuer Zeitraum, zaehlt das Kontingent auf B sofort nur dessen Minuten: 3 statt 28 gebucht, 27 frei", GRENZE, async (t) => {
  const k = await kundeMitAbo({
    plan: "starter",
    periodenbeginnIso: ALTER_PERIODENBEGINN_ISO,
    gebucht: [
      { menge: 25, occurredAt: GEBUCHT_IN_ALTER_PERIODE_ISO },
      { menge: 3, occurredAt: GEBUCHT_IN_NEUER_PERIODE_ISO },
    ],
  });
  const basisB = await anzeigeServer(t, { store: k.b, tenant: k.tenant, anmeldung: k.anmeldung });
  const vorher = await kontingentAuf(basisB, k.anmeldung.cookie);
  assert.equal(vorher.quota.usedMinutes, 28, "Ausgangslage: alter Zeitraum, 25 + 3 Minuten");

  await k.a.setTenantSubscription(k.tenant, { currentPeriodStart: sekunden(NEUER_PERIODENBEGINN_ISO) });

  const { quota, prozent } = await kontingentAuf(basisB, k.anmeldung.cookie);
  assert.deepEqual(
    quota,
    { includedMinutes: STARTER, usedMinutes: 3, remainingMinutes: STARTER - 3, exhausted: false },
    "B rechnet ab dem Periodenbeginn, den A in die Datenbank geschrieben hat",
  );
  assert.equal(prozent, 10, "3 von 30 Minuten sind 10 %");
});

function signiert(meldung) {
  const rumpf = JSON.stringify(meldung);
  const zeit = Math.floor(jetztMs() / MS_JE_SEKUNDE);
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return { rumpf, signatur: `t=${zeit},v1=${pruefsumme}` };
}

function businessAbo(kunde) {
  return {
    id: `sub_${kunde}`,
    object: "subscription",
    customer: kunde,
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: null,
    items: {
      object: "list",
      data: [
        {
          id: `si_${kunde}`,
          price: { id: BUSINESS_PREIS },
          current_period_start: sekunden(NEUER_PERIODENBEGINN_ISO),
          current_period_end: PERIODENENDE_SEKUNDEN,
        },
      ],
    },
  };
}

async function bezahltAn(speicher, kunde) {
  const { rumpf, signatur } = signiert({
    id: `evt_kontingent_frisch_${kunde}`,
    type: "customer.subscription.updated",
    created: Math.floor(jetztMs() / MS_JE_SEKUNDE),
    data: { object: { object: "subscription", id: `sub_${kunde}`, customer: kunde } },
  });
  const audits = [];
  const profile = [];
  const antwort = {};
  const res = {
    status(code) {
      antwort.status = code;
      return this;
    },
    json(koerper) {
      antwort.status ??= HTTP_OK;
      antwort.koerper = koerper;
      return this;
    },
  };
  const store = Object.create(speicher, {
    setProfile: {
      value: async (tenant, tier) => {
        profile.push([tenant, tier]);
        return speicher.setProfile(tenant, tier);
      },
    },
  });
  const { route } = stripeRouteMitVerarbeitung({
    mandantFuerStripeKunde: (kunde) => store.findTenantByCustomer(kunde),
    config: { billing: STRIPE_KONFIG, server: { publicUrl: "https://kontingent-frisch.invalid" } },
    store,
    messaging: null,
    sendeAlarm: () => {},
    audit: (aktion, _req, detail) => audits.push(`${aktion} ${detail}`),
    billing: stripeAboAttrappe((gesucht) => (gesucht === kunde ? [businessAbo(kunde)] : [])),
    accounts: { setStatus: async () => {} },
    sessions: { invalidateByTenant: async () => {} },
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    numberProvisioner: null,
    nummernFreigabe: null,
    auditStore: { record: async () => {} },
  });
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": signatur } }, res);
  return { ...antwort, audits, profile };
}

test("Aktivierung auf A fuer einen Kunden, dessen Stripe-Kunde B nach dem Start von A eingetragen hat: das Tarifprofil kommt aus dem Tarif business in der Datenbank", GRENZE, async () => {
  const k = await kundeMitAbo({ plan: "starter", periodenbeginnIso: ALTER_PERIODENBEGINN_ISO });
  const kunde = `cus_${k.tenant}`;
  await k.db.query("UPDATE tenant SET kyc_level = NULL, abo_zustand = 'zahlung_offen', stripe_plan_slug = NULL WHERE id = $1", [k.tenant]);
  await k.b.setTenantStripe(k.tenant, { customerId: kunde });

  const ergebnis = await bezahltAn(k.a, kunde);

  assert.equal(ergebnis.status, HTTP_OK, JSON.stringify(ergebnis.koerper));
  const aktivierung = ergebnis.audits.find((zeile) => zeile.startsWith("stripe_webhook_activate"));
  assert.ok(aktivierung, `erwartet eine Aktivierung, Audits: ${ergebnis.audits.join(" | ")}`);
  assert.match(aktivierung, /profile=ok:/, "das Tarifprofil wird gesetzt, nicht profile=skip:no_plan");
  assert.equal(ergebnis.profile.length, 1, "genau ein Tarifprofil geschrieben");
  assert.equal(ergebnis.profile[0][0], k.tenant);
  const { rows } = await k.db.query("SELECT stripe_plan_slug FROM tenant WHERE id = $1", [k.tenant]);
  assert.equal(rows[0].stripe_plan_slug, "business", "der Tarif aus der Abo-Liste von Stripe steht in der Datenbank");
});
