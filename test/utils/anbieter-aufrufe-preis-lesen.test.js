import { test, mock, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";

const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;
const PREIS_STARTER = "price_lesen_starter";
const PREIS_PLUS = "price_lesen_plus";
const PREIS_BUSINESS = "price_lesen_business";
const JSON_KOPF = { "content-type": "application/json" };
const PREISE = {
  [`/v1/prices/${PREIS_STARTER}`]: { unit_amount: 799, currency: "eur" },
  [`/v1/prices/${PREIS_PLUS}`]: { unit_amount: 1499, currency: "eur" },
  [`/v1/prices/${PREIS_BUSINESS}`]: { unit_amount: 2799, currency: "eur" },
};

const stripeStub = http.createServer((req, res) => {
  req.resume();
  const pfad = new URL(req.url, "http://stub").pathname;
  if (pfad.endsWith(PREIS_BUSINESS))
    return res.writeHead(HTTP_ZU_VIELE, JSON_KOPF).end(JSON.stringify({ error: { message: "zu viele" } }));
  res.writeHead(HTTP_OK, JSON_KOPF).end(JSON.stringify(PREISE[pfad]));
});
await new Promise((bereit) => stripeStub.listen(0, "127.0.0.1", bereit));

Object.assign(process.env, {
  STRIPE_API_BASE: `http://127.0.0.1:${stripeStub.address().port}`,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: PREIS_STARTER,
  STRIPE_PLUS_PRICE_ID: PREIS_PLUS,
  STRIPE_BUSINESS_PRICE_ID: PREIS_BUSINESS,
  PAYMENT_ENABLED: "true",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
});

const { starteHermesImTestprozess } = await import("../abrechnung/server-mit-testdatenbank.js");
const { warteAuf } = await import("../gemeinsam/instanz-ausgabe.js");
const { mitVergehendenPausen } = await import("../helpers/pausen-vergehen.js");
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");

after(async () => {
  await new Promise((fertig) => stripeStub.close(fertig));
});

const boot = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
  const sondeGemeldet = new Promise((erfuellt) => {
    mock.method(console, "log", (...teile) => {
      const zeile = teile.join(" ");
      if (zeile.startsWith("[price-drift]")) erfuellt();
    });
  });
  await mitVergehendenPausen(async () => {
    const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
    laufendesHermes();
    await warteAuf(() => "Meldung der Preisprobe beim Start", () => sondeGemeldet);
  });
  mock.restoreAll();
  await telemetrie.spuele();
  return { exporte };
});

test("preis-lesen: zwei Aufrufe zaehlen ok, einer mit fuenfmal Stripe 429 zaehlt einmal 429 und vier Wiederholungen", () => {
  const punkte = zaehlerPunkte(boot.exporte).sort((a, b) => a.vorgang.localeCompare(b.vorgang) || a.ergebnis.localeCompare(b.ergebnis));
  assert.deepEqual(punkte, [
    { anbieter: "stripe", vorgang: "preis-lesen", ergebnis: "429", wert: 1 },
    { anbieter: "stripe", vorgang: "preis-lesen", ergebnis: "ok", wert: 2 },
    { anbieter: "stripe", vorgang: "wiederholung", ergebnis: "429", wert: 4 },
  ]);
});

test("preis-lesen: die Messung nennt weder Preis-Kennungen noch den Fehlertext von Stripe", () => {
  const text = JSON.stringify(boot.exporte);
  for (const verboten of [PREIS_STARTER, PREIS_PLUS, PREIS_BUSINESS, "zu viele"]) assert.ok(!text.includes(verboten), verboten);
});
