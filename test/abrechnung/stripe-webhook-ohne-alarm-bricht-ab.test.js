import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import express from "express";

import { makeStripeWebhookRoute } from "../../src/billing/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { STRIPE_ALARM_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { makePgTestStore } from "../pg-helpers.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";

const FRIST = { timeout: 5000 };
const KUNDE = "cus_alarm_uebergeben";
const STARTER_PREIS = "price_starter_alarm";
const STRIPE_KONFIG = { stripeStarterPriceId: STARTER_PREIS, stripeBusinessPriceId: "price_business_alarm" };
const AKTIVIERUNG_ALARM_PRAEFIX = "[Hermes] Aktivierung wartet auf Provisioning: ";
const ANLASS = "stripe-money-event";
const MANDANT_SQL = `INSERT INTO tenant (id, status, owner_name, first_name, stripe_customer_id)
  VALUES ($1, 'suspended', 'Kunde Alarm', 'Kunde', $2) ON CONFLICT (id) DO NOTHING`;

const FESTE_ZEIT_MS = Date.parse("2026-12-22T10:00:00.000Z");

const speicher = await makePgTestStore();

const aktivesAbo = (kunde) => ({
  id: `sub_${kunde}`,
  object: "subscription",
  customer: kunde,
  status: "active",
  cancel_at_period_end: false,
  items: { object: "list", data: [{ id: `si_${kunde}`, price: { id: STARTER_PREIS } }] },
});

function aufbau({ provision, ...mehr }) {
  return {
    config: withConfigNamespaces({ paymentEnabled: true, stripeWebhookSecret: STRIPE_ALARM_GEHEIMNIS, ...STRIPE_KONFIG }),
    store: speicher.store,
    mandantFuerStripeKunde: (kunde) => speicher.store.findTenantByCustomer(kunde),
    audit: () => {},
    accounts: { setStatus: async () => {} },
    sessions: { invalidateByTenant: async () => {} },
    billing: stripeAboAttrappe(() => []),
    provision,
    messaging: null,
    ...mehr,
  };
}

async function meldeAboAktiv(t, route, mandant) {
  const kunde = `${KUNDE}_${mandant}`;
  await speicher.db.query(MANDANT_SQL, [mandant, kunde]);
  await speicher.store.ensureTenant(mandant);
  const abo = { id: `sub_${randomUUID()}`, object: "subscription", status: "active", customer: kunde };
  const rumpf = JSON.stringify({
    id: `evt_alarm_${randomUUID()}`,
    type: "customer.subscription.updated",
    data: { object: { ...abo, metadata: { tenant_ref: mandant, plan_slug: "starter" } } },
  });
  const zeit = Math.floor(FESTE_ZEIT_MS / 1000);
  const mac = createHmac("sha256", STRIPE_ALARM_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const antwort = { status: () => antwort, json: () => antwort };
  t.mock.timers.enable({ apis: ["Date"], now: FESTE_ZEIT_MS });
  t.after(() => t.mock.timers.reset());
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": `t=${zeit},v1=${mac}` } }, antwort);
}

test("Stripe-Webhook: fehlt beim Aufbau sendeAlarm, bricht makeStripeWebhookRoute mit einem Fehler ab, statt bei einer gescheiterten Aktivierung still keinen Alarm zu senden", () => {
  assert.throws(
    () => makeStripeWebhookRoute(aufbau({ provision: async () => ({ ok: true, wert: { reason: "queued" } }) })),
    (fehler) => fehler instanceof Error && fehler.message.includes("sendeAlarm"),
    "ohne sendeAlarm darf die Route nicht entstehen; der Fehler nennt sendeAlarm",
  );
});

test("Stripe-Webhook: scheitert die Aktivierung, geht der Alarm genau einmal an das übergebene sendeAlarm, mit Präfix, Mandant, Anlass und den Wegen der Route", FRIST, async (t) => {
  const mandant = `t_alarm_${randomUUID().slice(0, 8)}`;
  const kunde = `${KUNDE}_${mandant}`;
  const alarme = [];
  const abhaengigkeiten = aufbau({
    provision: async () => ({ ok: false, fehler: "tenant_cap" }),
    billing: stripeAboAttrappe(() => [aktivesAbo(kunde)]),
    sendeAlarm: (argumente) => alarme.push(argumente),
  });
  await meldeAboAktiv(t, makeStripeWebhookRoute(abhaengigkeiten), mandant);
  assert.equal(alarme.length, 1, "die gescheiterte Aktivierung geht genau einmal an das übergebene sendeAlarm, nicht an eine selbst importierte Funktion");
  const [alarm] = alarme;
  assert.equal(alarm.prefix, AKTIVIERUNG_ALARM_PRAEFIX);
  assert.equal(alarm.detail, `tenant=${mandant} provision=withheld:tenant_cap`);
  assert.equal(alarm.logTag, ANLASS);
  assert.equal(alarm.store, abhaengigkeiten.store, "der Alarm bekommt den Speicher der Route");
  assert.equal(alarm.config, abhaengigkeiten.config, "der Alarm bekommt die Konfiguration der Route");
  assert.equal(alarm.messaging, abhaengigkeiten.messaging, "der Alarm bekommt den Nachrichtenweg der Route");
  assert.equal(alarm.jetzt().getTime(), FESTE_ZEIT_MS, "jetzt liefert die Uhrzeit des Alarms");
});

test("Stripe-Webhook: gelingt die Aktivierung, ruft die Route das übergebene sendeAlarm nicht", FRIST, async (t) => {
  const mandant = `t_alarm_ok_${randomUUID().slice(0, 8)}`;
  const kunde = `${KUNDE}_${mandant}`;
  const alarme = [];
  const route = makeStripeWebhookRoute(aufbau({
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    billing: stripeAboAttrappe(() => [aktivesAbo(kunde)]),
    sendeAlarm: (argumente) => alarme.push(argumente),
  }));
  await meldeAboAktiv(t, route, mandant);
  assert.deepEqual(alarme, []);
});

test("Web-Login: fehlt beim Aufbau sendeAlarm, bricht wireWebLogin ab, weil der Stripe-Webhook ohne Alarm nicht entsteht", FRIST, async () => {
  const { wireWebLogin } = await import("../../src/wiring/web-login.js");
  const { store, runner } = await makePgTestStore();
  const konfiguration = { ...webLoginBasisKonfiguration("https://api.workos.test"), billing: { paymentEnabled: true, stripeWebhookSecret: "whsec_alarm" } };
  await assert.rejects(
    () => wireWebLogin({
      app: express(),
      config: konfiguration,
      store,
      audit: () => {},
      provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
      createPortalRunner: () => runner,
      stripeWebhookPath: "/webhooks/stripe",
      appPath: "/app",
    }),
    (fehler) => fehler instanceof Error && fehler.message.includes("sendeAlarm"),
    "ohne sendeAlarm entsteht der Web-Login nicht; der Fehler nennt sendeAlarm",
  );
});
