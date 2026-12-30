import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { sqlWieHermes, starteHermesImTestprozess } from "./server-mit-testdatenbank.js";
import { STRIPE_NUR_US_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";

const WEBHOOK_PFAD = "/webhooks/stripe";
const KAUFLAND = "US";
const PLATTFORMLAND = "DE";
const MS_PER_S = 1000;
const ZEITGRENZE_MS = 60_000;
const NUMMERN_OBERGRENZE = 100;
const KUNDENLAENDER = [
  { land: "DE", sprache: "de", kaufland: KAUFLAND },
  { land: "FR", sprache: "fr", kaufland: KAUFLAND },
  { land: "CA", sprache: undefined, kaufland: "CA" },
  { land: undefined, sprache: undefined, kaufland: KAUFLAND },
];
const SCHALTER_WERTE = ["", "US"];
const STRIPE_BASIS = "https://stripe.nur-us.invalid";
const STARTER_PREIS = "price_starter_nur_us";

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store/eingang.js");
const { legeMandantAn } = await import("../pg-helpers.js");

const stripeKunde = (tenantId) => `cus_${tenantId}`;

function zahlungsEreignis(tenantId) {
  return JSON.stringify({
    type: "customer.subscription.created",
    data: {
      object: {
        id: `sub_${tenantId}`,
        customer: stripeKunde(tenantId),
        status: "active",
        metadata: { tenant_ref: tenantId, plan_slug: "starter" },
      },
    },
  });
}

function aktivesAbo(tenantId) {
  return {
    id: `sub_${tenantId}`,
    object: "subscription",
    customer: stripeKunde(tenantId),
    status: "active",
    cancel_at_period_end: false,
    latest_invoice: { total: 0 },
    items: { object: "list", data: [{ id: `si_${tenantId}`, price: { id: STARTER_PREIS } }] },
  };
}

async function mitStripeAbo(tenantId, ablauf) {
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = (ziel, init = {}) => {
    const adresse = new URL(String(ziel));
    if (adresse.origin !== STRIPE_BASIS)
      return echtesFetch(ziel, init);
    if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === stripeKunde(tenantId))
      return Promise.resolve(Response.json({ object: "list", data: [aktivesAbo(tenantId)], has_more: false }));
    if (adresse.pathname === `/v1/subscriptions/sub_${tenantId}`) return Promise.resolve(Response.json(aktivesAbo(tenantId)));
    return Promise.resolve(Response.json({}, { status: 404 }));
  };
  try {
    return await ablauf();
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

async function zahlungSendenUndVerarbeiten(t, hermes, tenantId) {
  const rumpf = zahlungsEreignis(tenantId);
  const zeit = Math.floor(Date.now() / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const antwort = await hermes.anfrage(WEBHOOK_PFAD, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": `t=${zeit},v1=${mac}` },
    body: rumpf,
  });
  await hermes.warteBis(t, () => stripeKundeVerarbeitet(sqlWieHermes, stripeKunde(tenantId)));
  return antwort;
}

async function kundeAnlegen(tenantId, land) {
  await laufendesHermes().db.transaction(async (transaktion) => {
    await legeMandantAn(transaktion, tenantId, { status: "suspended", firstName: "Kunde", ownerName: "Kunde Zahlung" });
    await transaktion.query("SELECT set_config('app.current_tenant', '', false)");
  });
  if (land) await store.setTenantGeo(tenantId, { country: land });
  await store.setTenantStripe(tenantId, { customerId: stripeKunde(tenantId) });
}

async function nummernVon(tenantId) {
  return (await store.nummernbildVon(tenantId)).numbers;
}

for (const { land, kaufland } of KUNDENLAENDER) {
  for (const schalter of SCHALTER_WERTE) {
    test(`Zahlung: Kunde mit Land ${land ?? "(leer)"} und FORCE_NUMBER_COUNTRY "${schalter}" bekommt Nummer mit Land ${kaufland}`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const hermes = laufendesHermes();
      Object.assign(config.billing, {
        stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
        stripeSecretKey: STRIPE_NUR_US_SCHLUESSEL,
        stripeApiBase: STRIPE_BASIS,
        stripeStarterPriceId: STARTER_PREIS,
      });
      Object.assign(config.provisioning, {
        provisioningEnabled: false,
        maxNumbersPerTenant: NUMMERN_OBERGRENZE,
        provisioningCountry: PLATTFORMLAND,
      });
      const tenantId = `t_zahlung_${land ?? "ohne"}_${schalter || "leer"}`;
      await kundeAnlegen(tenantId, land);

      const antwort = await mitStripeAbo(tenantId, () => zahlungSendenUndVerarbeiten(t, hermes, tenantId));

      assert.equal(antwort.status, 200);
      const nummern = await nummernVon(tenantId);
      assert.equal(nummern.length, 1, "genau ein Nummern-Datensatz");
      assert.equal(nummern[0].country, kaufland);
    });
  }
}
