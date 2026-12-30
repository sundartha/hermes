import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mock, test } from "node:test";

import { sendBootstrapAlertSms } from "../../src/anrufe/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { SLACK_WEBHOOK_ADRESSE, SLACK_WEBHOOK_GEHEIMER_TEIL, STRIPE_ALARM_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeRouteMitVerarbeitung } from "../gemeinsam/stripe-route-mit-verarbeitung.js";
import { makePgTestStore } from "../pg-helpers.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";

const FRIST = { timeout: 5000 };
const KUNDE = "cus_slack1";
const STARTER_PREIS = "price_starter_slack";
const STRIPE_KONFIG = {
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: "price_business_slack",
  minutenJeTarif: KONTINGENT_JE_TARIF,
};
const MELDEZEILE_VOR_MANDANT = "[Hermes] Aktivierung wartet auf Provisioning: tenant=";
const MELDEZEILE_NACH_MANDANT = " provision=withheld:tenant_cap";
const ANLASS = "stripe-money-event";
const MANDANT_SQL = `INSERT INTO tenant (id, status, owner_name, first_name, stripe_customer_id)
  VALUES ($1, 'suspended', 'Kunde Slack', 'Kunde', $2) ON CONFLICT (id) DO NOTHING`;
const FESTE_ZEIT_MS = Date.parse("2026-12-21T10:00:00.000Z");

const speicher = await makePgTestStore();

const aktivesAbo = () => ({
  id: "sub_slack1",
  object: "subscription",
  customer: KUNDE,
  status: "active",
  cancel_at_period_end: false,
  items: { object: "list", data: [{ id: "si_slack1", price: { id: STARTER_PREIS } }] },
});

const stripeBilling = stripeAboAttrappe(() => [aktivesAbo()]);

const kundeVon = (mandant) => `${KUNDE}_${mandant}`;

async function melde(mandant) {
  const { store, db } = speicher;
  await db.query(MANDANT_SQL, [mandant, kundeVon(mandant)]);
  await store.ensureTenant(mandant);
  const abo = { id: `sub_slack_${randomUUID()}`, object: "subscription", status: "active", customer: kundeVon(mandant) };
  const ereignis = {
    id: `evt_slack_${randomUUID()}`,
    type: "customer.subscription.updated",
    data: { object: { ...abo, metadata: { tenant_ref: mandant, plan_slug: "starter" } } },
  };
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(FESTE_ZEIT_MS / 1000);
  const mac = createHmac("sha256", STRIPE_ALARM_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const { route } = stripeRouteMitVerarbeitung({
    mandantFuerStripeKunde: (kunde) => store.findTenantByCustomer(kunde),
    sendeAlarm: sendBootstrapAlertSms,
    config: withConfigNamespaces({
      paymentEnabled: true,
      stripeWebhookSecret: STRIPE_ALARM_GEHEIMNIS,
      betterstackAlertUrl: SLACK_WEBHOOK_ADRESSE,
      ...STRIPE_KONFIG,
    }),
    store,
    audit: () => {},
    accounts: { setStatus: async () => {} },
    sessions: { invalidateByTenant: async () => {} },
    billing: stripeBilling,
    provision: async () => ({ ok: false, fehler: "tenant_cap" }),
  });
  const antwort = { status: () => antwort, json: () => antwort };
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": `t=${zeit},v1=${mac}` } }, antwort);
}

function slackAbfangen(t, antworten) {
  const sendungen = [];
  let ersteSendung;
  const gesendet = new Promise((bereit) => (ersteSendung = bereit));
  mock.method(globalThis, "fetch", (ziel, init) => {
    sendungen.push({ ziel: String(ziel), init });
    ersteSendung();
    return antworten();
  });
  t.mock.timers.enable({ apis: ["Date"], now: FESTE_ZEIT_MS });
  t.after(() => mock.restoreAll());
  return { sendungen, gesendet };
}

function fehlerzeilenSammeln() {
  const zeilen = [];
  let ersteZeile;
  const geloggt = new Promise((bereit) => (ersteZeile = bereit));
  mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    ersteZeile();
  });
  return { zeilen, geloggt };
}

test("eine Stripe-Betriebsmeldung geht als genau ein POST mit Slack-Text an den Slack-Eingang", FRIST, async (t) => {
  const { sendungen, gesendet } = slackAbfangen(t, async () => new Response("ok", { status: 200 }));
  await melde("t_slack_eins");
  await gesendet;
  assert.equal(sendungen.length, 1, "genau eine Meldung geht an den Slack-Eingang");
  const [{ ziel, init }] = sendungen;
  assert.equal(ziel, SLACK_WEBHOOK_ADRESSE);
  assert.equal(init.method, "POST");
  assert.equal(new Headers(init.headers).get("content-type"), "application/json");
  const koerper = JSON.parse(init.body);
  assert.deepEqual(Object.keys(koerper), ["text"], "der Slack-Koerper hat genau den Schluessel text, kein incident");
  const meldezeile = `${MELDEZEILE_VOR_MANDANT}t_slack_eins${MELDEZEILE_NACH_MANDANT}`;
  assert.match(koerper.text, /^Alarm stripe-money-event:\S+: /, "der Text beginnt mit Alarm und dem Schluessel der Meldung");
  assert.ok(koerper.text.endsWith(`: ${meldezeile}`), "der Text endet mit der Meldezeile");
});

test("Slack antwortet 500: die Logzeile nennt Anlass, Schluessel und Status, nie die Adresse", FRIST, async (t) => {
  const { sendungen, gesendet } = slackAbfangen(t, async () => new Response("fehler", { status: 500 }));
  const { zeilen, geloggt } = fehlerzeilenSammeln();
  await melde("t_slack_zwei");
  await gesendet;
  await geloggt;
  assert.equal(sendungen.length, 1);
  assert.equal(zeilen.length, 1);
  assert.match(zeilen[0], new RegExp(`^\\[${ANLASS}\\] Better-Stack-Meldung ${ANLASS}:\\S+ nicht zugestellt: HTTP 500$`));
  assert.equal(zeilen[0].includes(SLACK_WEBHOOK_GEHEIMER_TEIL), false, "der geheime Pfadteil steht nie im Log");
  assert.equal(zeilen[0].includes("hooks.slack.com"), false, "die Slack-Adresse steht nie im Log");
});

test("der Abruf an Slack wirft: die Logzeile nennt nur den Fehlernamen, nie die Adresse", FRIST, async (t) => {
  const { gesendet } = slackAbfangen(t, () => Promise.reject(new TypeError(`fetch failed ${SLACK_WEBHOOK_ADRESSE}`)));
  const { zeilen, geloggt } = fehlerzeilenSammeln();
  await melde("t_slack_drei");
  await gesendet;
  await geloggt;
  assert.equal(zeilen.length, 1);
  assert.match(zeilen[0], new RegExp(`^\\[${ANLASS}\\] Better-Stack-Meldung ${ANLASS}:\\S+ nicht zugestellt: TypeError$`));
  assert.equal(zeilen[0].includes(SLACK_WEBHOOK_GEHEIMER_TEIL), false, "der geheime Pfadteil steht nie im Log");
});
