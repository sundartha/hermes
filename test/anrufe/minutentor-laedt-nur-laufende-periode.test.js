import assert from "node:assert/strict";
import { test } from "node:test";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

Object.assign(process.env, {
  PAYMENT_ENABLED: "true",
  STRIPE_API_BASE: "http://127.0.0.1:1",
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: "price_minutentor_starter",
  STRIPE_BUSINESS_PRICE_ID: "price_minutentor_business",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
});

const { starteHermesMitPglite, LOGIN_SUB } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true });
const { USAGE_EVENT_KIND } = await import("../../src/begriffe/abrechnung.ts");
const { makePgStore } = await import("../pg-helpers.js");
const store = await import("../../src/store.js");

const PERIODENBEGINN = "2026-11-01T00:00:00.000Z";
const VOR_DER_PERIODE = "2026-10-15T12:00:00.000Z";
const PLAN_MINUTEN = 30;
const MS_JE_SEKUNDE = 1000;
const ZAHLUNG_NOETIG = 402;

async function andereInstanzBucht(db, tenantId, buchungen) {
  const runner = {
    withClient: (arbeit) => arbeit({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const fremd = makePgStore(runner);
  await fremd.init();
  const ids = buchungen.map(([occurredAt, quantity]) => {
    const ereignis = fremd.recordUsageEvent({
      tenantId,
      callId: null,
      kind: USAGE_EVENT_KIND.VOICE_MINUTE,
      quantity,
      costCents: 3,
      occurredAt,
    });
    return ereignis.id;
  });
  await fremd.drainFlushes();
  return ids;
}

test("Ein Anruf ueber verbrauchten Plan-Minuten wird abgelehnt, ohne Verbrauch frueherer Perioden zu laden", async () => {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await store.setTenantSubscription(tenantId, {
    planSlug: "starter",
    currentPeriodStart: Date.parse(PERIODENBEGINN) / MS_JE_SEKUNDE,
  });
  await store.drainFlushes();
  const [, laufend] = await andereInstanzBucht(hermes.db, tenantId, [
    [VOR_DER_PERIODE, 1],
    [PERIODENBEGINN, PLAN_MINUTEN],
  ]);
  const antwort = await hermes.anfrage("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to: "+4917312345681", objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") }),
  });
  const { error } = await antwort.json();
  assert.equal(antwort.status, ZAHLUNG_NOETIG, error);
  assert.equal(error, "minutes", "error ist der Sperrgrund, kein Satz");
  const { usageEvents } = store.load();
  assert.deepEqual(
    usageEvents.filter((ereignis) => ereignis.tenantId === tenantId).map((ereignis) => ereignis.id),
    [laufend],
  );
});
