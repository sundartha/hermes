import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { dauerPunkte, mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";

const HTTP_OK = 200;
const TENANT = "t_lesen";
const KUNDE = "cus_lesen";
const KARTE = "pm_lesen";
const ABO = "sub_lesen";
const JSON_KOPF = { "content-type": "application/json" };
const MS_JE_SEKUNDE = 1000;
const ZEITGRENZE_MS = 60_000;
const WEBHOOK_PFAD = "/webhooks/stripe";

const KARTEN_PFAD = "/v1/payment_methods/";
const ABO_LISTE = "/v1/subscriptions";
const STARTER_PREIS = "price_starter_lesen";

const ABO_BEI_STRIPE = {
  id: ABO,
  object: "subscription",
  customer: KUNDE,
  status: "active",
  cancel_at_period_end: false,
  default_payment_method: KARTE,
  items: { object: "list", data: [{ id: "si_lesen", price: { id: STARTER_PREIS } }] },
};
const anfragenAnStripe = [];
const stripeStub = http.createServer((req, res) => {
  req.resume();
  const pfad = new URL(req.url, "http://stub").pathname;
  anfragenAnStripe.push(pfad);
  if (pfad === ABO_LISTE)
    return res.writeHead(HTTP_OK, JSON_KOPF).end(JSON.stringify({ object: "list", data: [ABO_BEI_STRIPE], has_more: false }));
  res.writeHead(HTTP_OK, JSON_KOPF).end(JSON.stringify({ type: "card" }));
});
await new Promise((bereit) => stripeStub.listen(0, "127.0.0.1", bereit));

process.env.STRIPE_API_BASE = `http://127.0.0.1:${stripeStub.address().port}`;
process.env.STRIPE_SECRET_KEY = STRIPE_LESEN_SCHLUESSEL;

const { sqlWieHermes, starteHermesImTestprozess } = await import("../abrechnung/server-mit-testdatenbank.js");
const { mitVergehendenPausen } = await import("../helpers/pausen-vergehen.js");
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const { config } = await import("../../src/config.ts");
const { legeMandantAn } = await import("../pg-helpers.js");

after(async () => {
  await new Promise((fertig) => stripeStub.close(fertig));
});

function ereignis() {
  const objekt = {
    id: ABO,
    customer: KUNDE,
    status: "active",
    metadata: { tenant_ref: TENANT, plan_slug: "starter" },
    default_payment_method: KARTE,
  };
  return JSON.stringify({ id: "evt_lesen", type: "customer.subscription.updated", created: Math.floor(Date.now() / MS_JE_SEKUNDE), data: { object: objekt } });
}

async function webhookLauf(t) {
  Object.assign(config.billing, { stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS, stripeStarterPriceId: STARTER_PREIS });
  await laufendesHermes().db.transaction(async (transaktion) => {
    await legeMandantAn(transaktion, TENANT, { stripeCustomerId: KUNDE });
    await transaktion.query("SELECT set_config('app.current_tenant', '', false)");
  });
  const body = ereignis();
  const zeit = Math.floor(Date.now() / MS_JE_SEKUNDE);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${body}`).digest("hex");
  await mitVergehendenPausen(async () => {
    const { status } = await laufendesHermes().anfrage(WEBHOOK_PFAD, {
      method: "POST",
      headers: { ...JSON_KOPF, "stripe-signature": `t=${zeit},v1=${mac}` },
      body,
    });
    assert.equal(status, HTTP_OK);
    await laufendesHermes().warteBis(t, () => stripeKundeVerarbeitet(sqlWieHermes, KUNDE));
  });
}

test("Liest Hermes nach einem Stripe-Webhook die Zahlart, zaehlt der Aufruf als ok, mit genau einem Dauer-Eintrag je Aufruf nur unter anbieter und vorgang", { timeout: ZEITGRENZE_MS }, async (t) => {
  const exporte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte: empfangen }) => {
    await webhookLauf(t);
    await telemetrie.spuele();
    return empfangen;
  });
  const aufrufe = anfragenAnStripe.filter((pfad) => pfad.startsWith(KARTEN_PFAD)).length;
  assert.ok(aufrufe >= 1, "Hermes hat die Zahlart bei Stripe gelesen");
  assert.deepEqual(
    zaehlerPunkte(exporte).filter(({ vorgang }) => vorgang === "zahlart-lesen"),
    [{ anbieter: "stripe", vorgang: "zahlart-lesen", ergebnis: "ok", wert: aufrufe }],
  );
  assert.deepEqual(
    dauerPunkte(exporte).filter(({ attribute }) => attribute.vorgang === "zahlart-lesen"),
    [{ attribute: { anbieter: "stripe", vorgang: "zahlart-lesen" }, anzahl: aufrufe }],
  );
});
