import { test, mock, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { dauerPunkte, mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";

const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;
const HTTP_FEHLER = 500;
const TENANT = "t_lesen";
const KUNDE = "cus_lesen";
const KARTE = "pm_lesen";
const ABO = "sub_lesen";
const FEHLERTEXT_MIT_429 = "interner Fehler 429 fuer kunde-lesen@example.test";
const JSON_KOPF = { "content-type": "application/json" };
const MS_JE_SEKUNDE = 1000;
const ZEITGRENZE_MS = 60_000;
const WEBHOOK_PFAD = "/webhooks/stripe";

const KARTEN_PFAD = "/v1/payment_methods/";
const ABO_LISTE = "/v1/subscriptions";
const STARTER_PREIS = "price_starter_lesen";

const stripeAntworten = { abweichung: null, anfragen: [], aboBeiStripe: null };
const stripeStub = http.createServer((req, res) => {
  req.resume();
  const pfad = new URL(req.url, "http://stub").pathname;
  stripeAntworten.anfragen.push(pfad);
  const abweichung = stripeAntworten.abweichung;
  if (abweichung && pfad.startsWith(abweichung.ziel))
    return res.writeHead(abweichung.status, JSON_KOPF).end(JSON.stringify({ error: { message: abweichung.text } }));
  if (pfad === ABO_LISTE)
    return res.writeHead(HTTP_OK, JSON_KOPF).end(JSON.stringify({ object: "list", data: [stripeAntworten.aboBeiStripe], has_more: false }));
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

let zaehler = 0;

const kundeVon = (tenantId) => `${KUNDE}_${tenantId}`;

function aboBeiStripe({ tenantId }) {
  return {
    id: `${ABO}_${tenantId}`,
    object: "subscription",
    customer: kundeVon(tenantId),
    status: "active",
    cancel_at_period_end: false,
    default_payment_method: `${KARTE}_${tenantId}`,
    items: { object: "list", data: [{ id: `si_${tenantId}`, price: { id: STARTER_PREIS } }] },
  };
}

function ereignis({ id, tenantId }) {
  const objekt = {
    id: `${ABO}_${tenantId}`,
    customer: kundeVon(tenantId),
    status: "active",
    metadata: { tenant_ref: tenantId, plan_slug: "starter" },
    default_payment_method: `${KARTE}_${tenantId}`,
  };
  return JSON.stringify({ id, type: "customer.subscription.updated", created: Math.floor(Date.now() / MS_JE_SEKUNDE), data: { object: objekt } });
}

async function webhookLauf(t) {
  Object.assign(config.billing, { stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS, stripeStarterPriceId: STARTER_PREIS });
  zaehler += 1;
  const tenantId = `${TENANT}_${zaehler}`;
  stripeAntworten.aboBeiStripe = aboBeiStripe({ tenantId });
  await laufendesHermes().db.transaction(async (transaktion) => {
    await legeMandantAn(transaktion, tenantId, { stripeCustomerId: kundeVon(tenantId) });
    await transaktion.query("SELECT set_config('app.current_tenant', '', false)");
  });
  const body = ereignis({ id: `evt_lesen_${zaehler}`, tenantId });
  const zeit = Math.floor(Date.now() / MS_JE_SEKUNDE);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${body}`).digest("hex");
  const res = await mitVergehendenPausen(async () => {
    const antwort = await laufendesHermes().anfrage(WEBHOOK_PFAD, {
      method: "POST",
      headers: { ...JSON_KOPF, "stripe-signature": `t=${zeit},v1=${mac}` },
      body,
    });
    await laufendesHermes().warteBis(t, () => stripeKundeVerarbeitet(sqlWieHermes, kundeVon(tenantId)));
    return antwort;
  });
  return { status: res.status, koerper: await res.json() };
}

const FAELLE = [{ vorgang: "zahlart-lesen", pfad: KARTEN_PFAD, lauf: webhookLauf }];

async function gemessen(lauf) {
  return mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    const ergebnis = await lauf(telemetrie);
    await telemetrie.spuele();
    return { ergebnis, exporte };
  });
}

async function ruf(t, fall, abweichung) {
  stripeAntworten.abweichung = abweichung ? { ziel: fall.pfad, ...abweichung } : null;
  stripeAntworten.anfragen = [];
  const messung = await gemessen(() => fall.lauf(t));
  return { ...messung, aufrufe: stripeAntworten.anfragen.filter((pfad) => pfad.startsWith(fall.pfad)).length };
}

const zaehlungVon = (exporte, vorgang) => zaehlerPunkte(exporte).filter((p) => p.vorgang === vorgang);
const dauerVon = (exporte, vorgang) => dauerPunkte(exporte).filter((p) => p.attribute.vorgang === vorgang);

for (const fall of FAELLE) {
  test(`${fall.vorgang}: Erfolg zaehlt ok, genau ein Dauer-Eintrag je Aufruf mit nur anbieter und vorgang`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { exporte, aufrufe } = await ruf(t, fall);
    assert.ok(aufrufe >= 1);
    assert.deepEqual(zaehlungVon(exporte, fall.vorgang), [
      { anbieter: "stripe", vorgang: fall.vorgang, ergebnis: "ok", wert: aufrufe },
    ]);
    assert.deepEqual(dauerVon(exporte, fall.vorgang), [
      { attribute: { anbieter: "stripe", vorgang: fall.vorgang }, anzahl: aufrufe },
    ]);
  });

  test(`${fall.vorgang}: Stripe 500 zaehlt fehler, fuenfmal Stripe 429 zaehlt einmal 429`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const fehler = await ruf(t, fall, { status: HTTP_FEHLER, text: "kaputt" });
    assert.deepEqual(zaehlungVon(fehler.exporte, fall.vorgang), [
      { anbieter: "stripe", vorgang: fall.vorgang, ergebnis: "fehler", wert: fehler.aufrufe },
    ]);
    const gedrosselt = await ruf(t, fall, { status: HTTP_ZU_VIELE, text: "zu viele" });
    assert.equal(gedrosselt.aufrufe, 5, "Hermes wiederholt den abgewiesenen Aufruf viermal");
    assert.deepEqual(zaehlungVon(gedrosselt.exporte, fall.vorgang), [
      { anbieter: "stripe", vorgang: fall.vorgang, ergebnis: "429", wert: 1 },
    ]);
  });

  test(`${fall.vorgang}: 500 mit 429 im Text zaehlt fehler, der Text steht nicht im Export`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { exporte, aufrufe } = await ruf(t, fall, { status: HTTP_FEHLER, text: FEHLERTEXT_MIT_429 });
    assert.deepEqual(zaehlungVon(exporte, fall.vorgang), [
      { anbieter: "stripe", vorgang: fall.vorgang, ergebnis: "fehler", wert: aufrufe },
    ]);
    const text = JSON.stringify(exporte);
    for (const verboten of ["kunde-lesen@example.test", KUNDE, KARTE, ABO, TENANT])
      assert.ok(!text.includes(verboten), `Export enthaelt ${verboten}`);
  });
}

test("Antwort der Route bleibt mit und ohne Messung gleich, bei Erfolg und bei Stripe 429", { timeout: ZEITGRENZE_MS }, async (t) => {
  for (const fall of FAELLE) {
    for (const abweichung of [undefined, { status: HTTP_ZU_VIELE, text: "zu viele" }]) {
      stripeAntworten.abweichung = abweichung ? { ziel: fall.pfad, ...abweichung } : null;
      const ohne = await fall.lauf(t);
      assert.equal(ohne.status, HTTP_OK, fall.vorgang);
      const { ergebnis } = await ruf(t, fall, abweichung);
      assert.deepEqual(ergebnis, ohne, fall.vorgang);
    }
  }
});

test("Wirft das Erfassen, bleibt die Antwort gleich und die Logzeilen nennen nur anbieter und vorgang", { timeout: ZEITGRENZE_MS }, async (t) => {
  for (const fall of FAELLE) {
    stripeAntworten.abweichung = null;
    const ohne = await fall.lauf(t);
    const { ergebnis } = await gemessen(async (telemetrie) => {
      mock.method(telemetrie, "messeAnbieter", () => {
        throw new Error("Erfassen kaputt kunde-lesen@example.test");
      });
      const warnung = mock.method(console, "warn", () => {});
      const res = await fall.lauf(t);
      const zeilen = warnung.mock.calls.map((aufruf) => String(aufruf.arguments[0]));
      warnung.mock.restore();
      return { res, zeilen };
    });
    assert.deepEqual(ergebnis.res, ohne, fall.vorgang);
    assert.ok(ergebnis.zeilen.includes(`[anbieter-messung] Erfassen fehlgeschlagen anbieter=stripe vorgang=${fall.vorgang}`));
    assert.ok(ergebnis.zeilen.every((z) => /^\[anbieter-messung\] Erfassen fehlgeschlagen anbieter=stripe vorgang=[a-z-]+$/.test(z)));
  }
});
