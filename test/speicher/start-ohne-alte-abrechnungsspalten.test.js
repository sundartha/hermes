import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, TELNYX_KAUF_ECHT_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { BASIS_ENV, HTTP_OK, aufbau, rufe } from "../helpers/ausgehende-sperren.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { PLAN_PRICE_BOOT_ENV, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const MS_JE_SEKUNDE = 1_000;
const TAG_S = 86_400;
const BESTELL_PFAD = "/v2/number_orders";
const ALTE_SPALTEN = Object.freeze([
  ["usage", "budget_period_baseline_cents"],
  ["usage", "cost_correction_micro_cents_rem"],
  ["number", "payment_intent_id"],
  ["tenant", "stripe_number_setup_fee_exempt"],
]);
const SPALTEN_SQL = `SELECT table_name || '.' || column_name AS spalte FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name || '.' || column_name = ANY($1::text[])`;
const ABO_SQL = `SELECT status, abo_zustand, stripe_subscription_id, stripe_plan_slug,
  stripe_current_period_start::float8 AS beginn, stripe_current_period_end::float8 AS ende FROM tenant WHERE id = $1`;

const BESTAND = Object.freeze({ name: "bestand", stripe: "cus_bestand", abo: "sub_bestand", nummer: "+4930111222310" });
const NEU = Object.freeze({ name: "neu", stripe: "cus_neu", abo: "sub_neu" });
const VERBRAUCH = Object.freeze({ inputTokens: 1200, outputTokens: 340, calls: 7 });

const mandant = (kunde) => `t-${kunde.name}`;

function stripeAttrappe() {
  const abos = new Map();
  return {
    melde: (kunde, { preis, beginn, ende }) =>
      abos.set(kunde.stripe, {
        id: kunde.abo,
        object: "subscription",
        customer: kunde.stripe,
        status: "active",
        cancel_at_period_end: false,
        default_payment_method: null,
        latest_invoice: { total: 0 },
        items: { object: "list", data: [{ id: `si_${kunde.abo}`, price: { id: preis }, current_period_start: beginn, current_period_end: ende }] },
      }),
    antworte({ req, res }) {
      const adresse = new URL(req.url, "http://stripe.invalid");
      const abo = [...abos.values()].find(({ id }) => adresse.pathname === `/v1/subscriptions/${id}`);
      const liste = { object: "list", data: [abos.get(adresse.searchParams.get("customer"))].filter(Boolean), has_more: false };
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify(abo ?? liste));
    },
  };
}

const EINKAUF_UMGEBUNG = Object.freeze({
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "US",
  GEO_ENABLED: "false",
  MAX_NUMBERS: "10",
  MAX_NUMBERS_PER_TENANT: "1",
  TELNYX_API_KEY: TELNYX_KAUF_ECHT_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "conn_alte_spalten",
});

async function starten(t, { kunde, zeile, usage = {}, vorStart = [], env = {} }) {
  const abos = stripeAttrappe();
  const stripe = await starteAnbieterServer(abos.antworte);
  t.after(() => stripe.close());
  const { tenants, numbers, profiles } = aufbau([{ name: kunde.name, ...zeile }]);
  const srv = await starteHermesAufPglite({
    env: {
      ...BASIS_ENV,
      ...vorspannMandantenUmgebung(tenants.map(({ id }) => id)),
      SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
      PAYMENT_ENABLED: "true",
      STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
      STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
      STRIPE_API_BASE: stripe.url,
      ...PLAN_PRICE_BOOT_ENV,
      ...env,
    },
    seed: { ...seedState({ tenants, numbers, profiles }), usage },
    vorStart: [...vorStart, ...ALTE_SPALTEN.map(([tabelle, spalte]) => ({ text: `ALTER TABLE ${tabelle} DROP COLUMN ${spalte}` }))],
  });
  t.after(() => srv.stop());
  const jetzt = await serverSekunden(srv);
  const { rows } = await srv.sql(SPALTEN_SQL, [ALTE_SPALTEN.map((paar) => paar.join("."))]);
  assert.deepEqual(rows, [], "der Start legt die alten Spalten nicht wieder an");
  return { srv, abos, periode: { beginn: jetzt - TAG_S, ende: jetzt + TAG_S } };
}

async function neuStarten(t, srv) {
  const neu = await srv.neustart();
  t.after(() => neu.stop());
  return neu;
}

async function serverSekunden(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
  assert.equal(antwort.status, HTTP_OK, "/healthz antwortet ohne die alten Spalten mit 200");
  return Math.floor(Date.parse(antwort.headers.get("date")) / MS_JE_SEKUNDE);
}

async function meldeAboGeaendert(srv, kunde) {
  const zeit = await serverSekunden(srv);
  const rumpf = JSON.stringify({
    id: `evt_${kunde.name}`,
    type: "customer.subscription.updated",
    created: zeit,
    data: { object: { id: kunde.abo, object: "subscription", customer: kunde.stripe, status: "active" } },
  });
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const antwort = await abrufMitFrist(`${srv.localUrl}/webhooks/stripe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${zeit},v1=${pruefsumme}` },
    body: rumpf,
  });
  assert.equal(antwort.status, HTTP_OK, "die Stripe-Meldung wird angenommen");
}

async function kundensicht(srv, kunde) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: { "X-Internal-Identity": `sub-${kunde.name}` } });
  const { usage, agent } = await antwort.json();
  assert.equal(antwort.status, HTTP_OK);
  return {
    verbrauch: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, calls: usage.calls },
    nummer: { number: agent.number, status: agent.numberStatus },
  };
}

function bestellteRufnummer({ body }) {
  const [{ phone_number: rufnummer }] = JSON.parse(body).phone_numbers;
  return rufnummer;
}

const aboZeile = async (srv, kunde) => (await srv.sql(ABO_SQL, [mandant(kunde)])).rows[0];

test(
  "Ohne die vier alten Abrechnungsspalten startet Hermes, und Verbrauch, Abo und Nummer eines Bestandskunden werden gelesen und geschrieben",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const { srv, abos, periode } = await starten(t, {
      kunde: BESTAND,
      zeile: { nr: BESTAND.nummer, tenant: { stripeCustomerId: BESTAND.stripe, stripeSubscriptionId: BESTAND.abo, stripePlanSlug: "starter" } },
      usage: { [mandant(BESTAND)]: VERBRAUCH },
      vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1", werte: [mandant(BESTAND)] }],
    });
    const nummer = { number: BESTAND.nummer, status: "active" };
    assert.deepEqual(await kundensicht(srv, BESTAND), { verbrauch: VERBRAUCH, nummer }, "Verbrauch und Nummer werden gelesen");

    abos.melde(BESTAND, { preis: PLAN_PRICE_BOOT_ENV.STRIPE_BUSINESS_PRICE_ID, ...periode });
    await meldeAboGeaendert(srv, BESTAND);
    const businessAbo = { status: "active", abo_zustand: "aktiv", stripe_subscription_id: BESTAND.abo, stripe_plan_slug: "business", ...periode };
    assert.deepEqual(await aboZeile(srv, BESTAND), businessAbo, "der Tarifwechsel aus Stripe steht in der Datenbank");

    const anruf = await rufe(srv, BESTAND.name);
    assert.equal(anruf.status, HTTP_OK, `der Kunde kann anrufen: ${JSON.stringify(anruf.body)}`);
    const nachAnruf = { verbrauch: { ...VERBRAUCH, calls: VERBRAUCH.calls + 1 }, nummer };
    assert.deepEqual(await kundensicht(srv, BESTAND), nachAnruf, "der Anruf wird zum bisherigen Verbrauch gezählt");

    const neu = await neuStarten(t, srv);
    assert.deepEqual(await kundensicht(neu, BESTAND), nachAnruf, "Verbrauch und Nummer überstehen den Neustart");
    assert.deepEqual(await aboZeile(neu, BESTAND), businessAbo, "das Abo übersteht den Neustart");
  },
);

test(
  "Ohne die vier alten Abrechnungsspalten bekommt ein neuer Kunde nach dem Abo genau eine Nummer, und sie übersteht den Neustart",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const telnyx = await startTelnyxProvisioningMock();
    t.after(() => telnyx.close());
    const { srv, abos, periode } = await starten(t, {
      kunde: NEU,
      zeile: { nr: null, tenant: { status: "suspended", kycLevel: "none", country: "US", stripeCustomerId: NEU.stripe } },
      env: { ...EINKAUF_UMGEBUNG, TELNYX_API_BASE: telnyx.url },
    });

    abos.melde(NEU, { preis: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID, ...periode });
    await meldeAboGeaendert(srv, NEU);
    await srv.warteBis(t, async () => (await kundensicht(srv, NEU)).nummer.status === "active");

    const bestellt = telnyx.requests.filter(({ method, path }) => method === "POST" && path === BESTELL_PFAD);
    assert.equal(bestellt.length, 1, "genau eine Bestellung bei Telnyx");
    const gekauft = { number: bestellteRufnummer(bestellt[0]), status: "active" };
    assert.deepEqual((await kundensicht(srv, NEU)).nummer, gekauft, "der Kunde sieht die bestellte Nummer");
    assert.deepEqual((await kundensicht(await neuStarten(t, srv), NEU)).nummer, gekauft, "die gekaufte Nummer übersteht den Neustart");
  },
);
