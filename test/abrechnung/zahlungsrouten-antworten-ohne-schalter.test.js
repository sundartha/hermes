import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { PLAN_PRICE_BOOT_ENV, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const ZEITGRENZE_MS = 120_000;

const KUNDE = "cus_zahlung_offen";
const ABO = "sub_stripe_zahlung_offen";
const OFFENES_ABO = {
  id: ABO,
  object: "subscription",
  customer: KUNDE,
  status: "past_due",
  cancel_at_period_end: false,
  items: { object: "list", data: [{ id: `si_${ABO}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID } }] },
};

async function stripeMitOffenemAbo(t) {
  const server = http.createServer((anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://stripe.invalid");
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === KUNDE)
      return antwort.end(JSON.stringify({ object: "list", data: [OFFENES_ABO], has_more: false }));
    return antwort.end(JSON.stringify(OFFENES_ABO));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((zu) => server.close(zu)));
  return `http://127.0.0.1:${server.address().port}`;
}

const ZAHLUNG_UMGEBUNG = {
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.zahlung-offen.invalid",
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
};

const ZAHLUNG_OFFEN = JSON.stringify({
  id: "evt_zahlung_offen",
  type: "invoice.payment_action_required",
  data: { object: { customer: KUNDE } },
});

function sendeEreignis(srv, signatur) {
  return abrufMitFrist(`${srv.localUrl}/webhooks/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": signatur },
    body: ZAHLUNG_OFFEN,
  });
}

async function serverZeitS(srv) {
  const { rows } = await srv.sql("SELECT floor(extract(epoch FROM now()))::int AS jetzt", []);
  return rows[0].jetzt;
}

test("Eine signierte Stripe-Meldung invoice.payment_action_required wird angewendet, eine gefaelschte abgelehnt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const stripeAdresse = await stripeMitOffenemAbo(t);
  const srv = await starteHermesAufTestdatenbank({
    env: { ...ZAHLUNG_UMGEBUNG, STRIPE_API_BASE: stripeAdresse },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "suspended", stripeCustomerId: KUNDE }] }),
  });
  const aboZustand = async () => {
    const { rows } = await srv.sql("SELECT abo_zustand FROM tenant WHERE id = $1", [BOOTSTRAP_TENANT_ID]);
    return rows[0].abo_zustand;
  };
  try {
    const zeit = await serverZeitS(srv);
    const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${ZAHLUNG_OFFEN}`).digest("hex");

    const gefaelscht = await sendeEreignis(srv, `t=${zeit},v1=${"0".repeat(pruefsumme.length)}`);
    assert.equal(gefaelscht.status, HTTP_BAD_REQUEST, "eine falsche Signatur wird abgelehnt");
    assert.deepEqual(await gefaelscht.json(), { error: "invalid_signature" });
    assert.notEqual(await aboZustand(), "zahlung_offen", "ein abgelehntes Ereignis ändert nichts");

    const angenommen = await sendeEreignis(srv, `t=${zeit},v1=${pruefsumme}`);
    assert.equal(angenommen.status, HTTP_OK, "das signierte Ereignis wird angenommen");
    assert.deepEqual(await angenommen.json(), { received: true });
    await srv.warteBis(t, () => stripeKundeVerarbeitet(srv.sql, KUNDE));
    assert.equal(await aboZustand(), "zahlung_offen", "das Ereignis weckt den Abgleich, Stripe liefert past_due");
  } finally {
    await srv.stop();
  }
});
