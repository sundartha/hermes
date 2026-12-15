import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const MELDE_PFAD = "/api/billing/flush-meters";
const UNBEKANNTER_PFAD = "/api/billing/gibt-es-nicht";
const AUDIT_SQL = "SELECT count(*)::int AS anzahl FROM audit_log WHERE action = 'meter_flush'";
const ZEITGRENZE_MS = 120_000;

const stripeAnfragen = [];

const stripe = http.createServer((anfrage, antwort) => {
  stripeAnfragen.push(`${anfrage.method} ${anfrage.url}`);
  anfrage.resume();
  anfrage.on("end", () => {
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end("{}");
  });
});
stripe.listen(0, "127.0.0.1");
await once(stripe, "listening");
after(() => {
  stripe.closeAllConnections();
  stripe.close();
});

Object.assign(process.env, {
  PAYMENT_ENABLED: "true",
  STRIPE_API_BASE: `http://127.0.0.1:${stripe.address().port}`,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: "price_starter_verbrauchsmeldung",
  STRIPE_BUSINESS_PRICE_ID: "price_business_verbrauchsmeldung",
  BILLING_FLUSH_EPOCH: "2000-01-01T00:00:00.000Z",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
});

const { starteHermesMitPglite } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true });
const store = await import("../../src/store.js");

async function betreiberMitOffenemVerbrauch() {
  const hermes = laufendesHermes();
  const { sessionCookie } = await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await store.recordUsageEventBestaetigt({ id: "ue_verbrauchsmeldung", tenantId, kind: "voice_minute", quantity: 2, costCents: 0 });
  await store.drainFlushes();
  return { hermes, sessionCookie };
}

const alsBetreiber = (hermes, sessionCookie, pfad) =>
  hermes.anfrage(pfad, { method: "POST", headers: { cookie: sessionCookie, "content-type": "application/json" }, body: "{}" });

test("Betreiber ruft POST /api/billing/flush-meters auf: 404 wie eine unbekannte Route, kein Stripe-Kontakt, kein Audit meter_flush", { timeout: ZEITGRENZE_MS }, async () => {
  const { hermes, sessionCookie } = await betreiberMitOffenemVerbrauch();
  const unbekannt = await alsBetreiber(hermes, sessionCookie, UNBEKANNTER_PFAD);
  await unbekannt.arrayBuffer();
  stripeAnfragen.length = 0;

  const antwort = await alsBetreiber(hermes, sessionCookie, MELDE_PFAD);
  await antwort.arrayBuffer();
  await store.drainFlushes();

  assert.equal(antwort.status, HTTP_NOT_FOUND, "die Verbrauchsmeldung an Stripe gibt es nicht mehr, die Route antwortet 404");
  assert.equal(antwort.status, unbekannt.status, "die Route antwortet wie eine unbekannte Route");
  assert.deepEqual(stripeAnfragen, [], "kein Aufruf erreicht Stripe");
  const [{ anzahl }] = (await hermes.db.query(AUDIT_SQL)).rows;
  assert.equal(anzahl, 0, "kein Audit-Eintrag meter_flush");
});
