import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { LOGIN_SUB, sqlWieHermes, starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { STRIPE_ROUTEN_GEHEIMNIS, STRIPE_TAUSCH_WEGE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const MS_PER_S = 1000;
const ZEITGRENZE_MS = 60_000;
const TENANT = "t_tausch_wege";
const ALTE_NUMMER = "+4915799990003";
const ERSATZ_NUMMER = "+12025550133";
const JSON_KOPF = { "content-type": "application/json" };
const STRIPE_KUNDE = `cus_${TENANT}`;
const STRIPE_BASIS = "https://stripe.tausch-wege.invalid";
const STARTER_PREIS = "price_starter_tausch_wege";

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
const { runNummerntausch } = await import("../../src/nummern/eingang.ts");

async function mandantMitDeutscherNummer() {
  await legeMandantAn(laufendesHermes().db, TENANT, { status: "active", kycLevel: "card", ownerName: "Tausch Tester" });
  await store.setTenantStripe(TENANT, { customerId: STRIPE_KUNDE });
  const nummer = { id: "num_tausch_wege", tenantId: TENANT, e164: ALTE_NUMMER, provider: "telnyx", status: "active", providerNumberId: "pnum_alt_wege", country: "DE" };
  await laufendesHermes().db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));
  Object.assign(config.provisioning, {
    provisioningEnabled: true,
    maxNumbersPerTenant: 1,
  });
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeSecretKey: STRIPE_TAUSCH_WEGE_SCHLUESSEL,
    stripeApiBase: STRIPE_BASIS,
    stripeStarterPriceId: STARTER_PREIS,
  });
}

const aktivesAbo = () => ({
  id: `sub_${TENANT}`,
  object: "subscription",
  customer: STRIPE_KUNDE,
  status: "active",
  cancel_at_period_end: false,
  latest_invoice: { total: 0 },
  items: { object: "list", data: [{ id: `si_${TENANT}`, price: { id: STARTER_PREIS } }] },
});

async function mitAktivemAbo(ablauf) {
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = (ziel, init = {}) => {
    const adresse = new URL(String(ziel));
    if (adresse.origin !== STRIPE_BASIS)
      return echtesFetch(ziel, init);
    if (adresse.pathname === "/v1/subscriptions") return Promise.resolve(Response.json({ object: "list", data: [aktivesAbo()], has_more: false }));
    return Promise.resolve(Response.json(aktivesAbo()));
  };
  try {
    return await ablauf();
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

async function betreiberAnfrage(pfad, koerper) {
  const hermes = laufendesHermes();
  const { sessionCookie } = await hermes.anmelden();
  await hermes.db.query(
    "UPDATE tenant SET status = 'active' WHERE id IN (SELECT tenant_id FROM account WHERE sub = $1)",
    [LOGIN_SUB],
  );
  return hermes.anfrage(pfad, {
    method: "POST",
    headers: { ...JSON_KOPF, cookie: sessionCookie },
    body: JSON.stringify(koerper),
  });
}

async function zahlungSendenUndVerarbeiten(t) {
  const rumpf = JSON.stringify({
    type: "customer.subscription.created",
    data: {
      object: { id: `sub_${TENANT}`, customer: STRIPE_KUNDE, status: "active", metadata: { tenant_ref: TENANT, plan_slug: "starter" } },
    },
  });
  const zeit = Math.floor(Date.now() / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return mitAktivemAbo(async () => {
    const antwort = await laufendesHermes().anfrage("/webhooks/stripe", {
      method: "POST",
      headers: { ...JSON_KOPF, "stripe-signature": `t=${zeit},v1=${mac}` },
      body: rumpf,
    });
    await laufendesHermes().warteBis(t, () => stripeKundeVerarbeitet(sqlWieHermes, STRIPE_KUNDE));
    return antwort;
  });
}

async function nummernDesMandanten() {
  return (await store.nummernbildVon(TENANT)).numbers;
}

async function pruefeAlleWegeGesperrt(t) {
  const onboard = await betreiberAnfrage("/api/onboard", { tenantId: TENANT });
  assert.equal(onboard.status, HTTP_CONFLICT);
  const retry = await betreiberAnfrage("/api/onboard/retry", { tenantId: TENANT });
  assert.equal(retry.status, HTTP_CONFLICT);
  assert.match((await retry.json()).error, /already_provisioned/);
  const zahlung = await zahlungSendenUndVerarbeiten(t);
  assert.equal(zahlung.status, HTTP_OK);
}

test("Kriterium 12: Mandant mit +49-Nummer bleibt fuer Onboarding, Wiederholung und Zahlung gesperrt, auch nach dem Tausch", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mandantMitDeutscherNummer();

  await pruefeAlleWegeGesperrt(t);
  assert.equal((await nummernDesMandanten()).length, 1, "die normalen Wege legen keine zweite Nummer an");

  const anbieter = {
    searchNumbers: async () => [{ e164: ERSATZ_NUMMER }],
    bestellungenZurReferenz: async () => [],
    orderNumber: async ({ e164 }) => ({ e164, providerNumberId: "pnum_neu_wege" }),
  };
  await runNummerntausch({
    store,
    config,
    numberProvisioning: () => anbieter,
    sipRegistrar: null,
    inboundTrunkSchreiber: null,
    logger: { log() {}, warn() {}, error() {} },
  });

  assert.equal((await nummernDesMandanten()).filter((nummer) => nummer.status === "active").length, 2);
  await pruefeAlleWegeGesperrt(t);
  assert.equal((await nummernDesMandanten()).length, 2, "auch nach dem Tausch entsteht ueber die Wege keine weitere Nummer");
});
