import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { STRIPE_KENNZAHLEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "./erfundene-geheimnisse.js";
import { fristSignal } from "./antwortfrist.mjs";
import { wertVon, zeitpunkt } from "./kennzahlen-anrufe.js";

const ROLLE = "kennzahlen_leser";
const ADRESSE = "postgres://kennzahlen-leser-attrappe.invalid/hermes";
const WEBHOOK_PFAD = "/webhooks/stripe";
const MS_PER_S = 1000;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const STRIPE_BASIS = "https://stripe.kennzahlen.invalid";
const NUMMERN_PLATTFORM_HOECHSTENS = 20;
const PREIS_JE_TARIF = { starter: "price_starter_kennzahlen", business: "price_business_kennzahlen" };

const laufendesHermes = await starteHermesMitPglite({
  alarmPostfach: "",
  zusatzRollen: [ROLLE],
  appRolleDatenbankAnlegen: true,
  appRolleVerwaltetZusatzRollen: true,
  appRolleErstelltRollen: true,
  clientBruecke: true,
  unterKennzahlenLeser: true,
  kennzahlenAdresse: ADRESSE,
  ohneStartanruf: true,
});
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store.js");
Object.assign(config.billing, {
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeSecretKey: STRIPE_KENNZAHLEN_SCHLUESSEL,
  stripeApiBase: STRIPE_BASIS,
  stripeStarterPriceId: PREIS_JE_TARIF.starter,
  stripeBusinessPriceId: PREIS_JE_TARIF.business,
});
Object.assign(config.provisioning, { maxNumbers: NUMMERN_PLATTFORM_HOECHSTENS });
const abosBeiStripe = new Map();
const stripeKunde = (tenantId) => `cus_${tenantId}`;

function stripeAbo(tenantId, { abo, plan, status }) {
  return {
    id: abo,
    object: "subscription",
    customer: stripeKunde(tenantId),
    status,
    cancel_at_period_end: false,
    latest_invoice: { total: 0 },
    items: { object: "list", data: [{ id: `si_${abo}`, price: { id: PREIS_JE_TARIF[plan] } }] },
  };
}

function stripeAntwort(adresse) {
  if (adresse.pathname === "/v1/subscriptions") {
    const liste = abosBeiStripe.get(adresse.searchParams.get("customer")) ?? [];
    return Response.json({ object: "list", data: liste, has_more: false });
  }
  const kennung = adresse.pathname.replace("/v1/subscriptions/", "");
  const abo = [...abosBeiStripe.values()].flat().find((eintrag) => eintrag.id === kennung);
  return Response.json(abo ?? {}, { status: abo ? HTTP_OK : HTTP_NOT_FOUND });
}

async function mitStripe(ablauf) {
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = async (ziel, init) => {
    const adresse = new URL(String(ziel));
    if (adresse.origin === STRIPE_BASIS) return stripeAntwort(adresse);
    return echtesFetch(ziel, { ...init, signal: AbortSignal.any([fristSignal(), ...(init?.signal ? [init.signal] : [])]) });
  };
  try {
    return await ablauf();
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

async function takt() {
  await store.kennzahlenTakt();
  return store.kennzahlenMomentaufnahme();
}

async function kundeMitKonto(kennung, tageVorher) {
  const { db } = laufendesHermes();
  const tenantId = `t_${kennung}`;
  store.load().tenants.push({ id: tenantId, status: "suspended", firstName: kennung, ownerName: kennung });
  store.save();
  await store.drainFlushes();
  await store.setTenantStripe(tenantId, { customerId: stripeKunde(tenantId) });
  store.save();
  await store.drainFlushes();
  await db.query("INSERT INTO account (sub, email, tenant_id, created_at) VALUES ($1, $2, $3, $4)", [
    `sub_${kennung}`,
    `${kennung}@kennzahlen.invalid`,
    tenantId,
    zeitpunkt(tageVorher, "08:00:00"),
  ]);
  return tenantId;
}

async function stripeSenden(ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(Date.now() / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const antwort = await mitStripe(() =>
    laufendesHermes().anfrage(WEBHOOK_PFAD, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${zeit},v1=${mac}` },
      body: rumpf,
    }),
  );
  assert.equal(antwort.status, HTTP_OK);
}

async function aboAnlegen(tenantId, abo, plan) {
  abosBeiStripe.set(stripeKunde(tenantId), [stripeAbo(tenantId, { abo, plan, status: "active" })]);
  await stripeSenden({
    type: "customer.subscription.created",
    data: { object: { id: abo, customer: stripeKunde(tenantId), status: "active", metadata: { tenant_ref: tenantId, plan_slug: plan } } },
  });
}

test("S6: zwei Kunden mit Konto von heute und einer von gestern ergeben anmeldungen_heute 2", async () => {
  const vorher = wertVon(await takt(), "anmeldungen_heute");
  await kundeMitKonto("heute_a", 0);
  await kundeMitKonto("heute_b", 0);
  await kundeMitKonto("gestern", 1);
  assert.equal(wertVon(await takt(), "anmeldungen_heute") - vorher, 2);
});

test("S19: nach invoice.payment_failed und dem Ende des Abos bei Stripe zählt das Abo starter nicht mehr", async () => {
  const tenantId = await kundeMitKonto("zahlt_nicht", 3);
  await aboAnlegen(tenantId, "sub_zahlt_nicht", "starter");
  assert.equal(wertVon(await takt(), "abos", { plan: "starter" }), 1);
  abosBeiStripe.set(stripeKunde(tenantId), [stripeAbo(tenantId, { abo: "sub_zahlt_nicht", plan: "starter", status: "canceled" })]);
  await stripeSenden({
    type: "invoice.payment_failed",
    data: { object: { subscription: "sub_zahlt_nicht", customer: stripeKunde(tenantId), metadata: { tenant_ref: tenantId } } },
  });
  assert.equal(wertVon(await takt(), "abos", { plan: "starter" }), 0);
});

test("S7: zwei Kunden mit starter, einer mit business und einer ohne Abo ergeben abos 2 und 1", async () => {
  for (const [kennung, plan] of [["s1", "starter"], ["s2", "starter"], ["b1", "business"]]) {
    await aboAnlegen(await kundeMitKonto(kennung, 4), `sub_${kennung}`, plan);
  }
  await kundeMitKonto("ohne_abo", 4);
  const zeilen = await takt();
  assert.equal(wertVon(zeilen, "abos", { plan: "starter" }), 2);
  assert.equal(wertVon(zeilen, "abos", { plan: "business" }), 1);
});

test("Kriterium 18: ein Abo, das bei Stripe past_due ist (Kopie zahlung_offen), zählt in abos business nicht mehr", async () => {
  const vorher = wertVon(await takt(), "abos", { plan: "business" });
  const tenantId = await kundeMitKonto("zahlung_offen", 5);
  await aboAnlegen(tenantId, "sub_zahlung_offen", "business");
  assert.equal(wertVon(await takt(), "abos", { plan: "business" }) - vorher, 1);
  abosBeiStripe.set(stripeKunde(tenantId), [stripeAbo(tenantId, { abo: "sub_zahlung_offen", plan: "business", status: "past_due" })]);
  await stripeSenden({
    type: "invoice.payment_failed",
    data: { object: { subscription: "sub_zahlung_offen", customer: stripeKunde(tenantId), metadata: { tenant_ref: tenantId } } },
  });
  assert.equal(
    wertVon(await takt(), "abos", { plan: "business" }) - vorher,
    0,
    "ein Mandant mit Kopie zahlung_offen zählt nicht in der Kennzahl abos",
  );
});

test("Kriterium 18: ein Abo mit Kopie aktiv zählt in abos business mit, auch wenn das alte Zahlungs-Halt-Feld gesetzt ist", async () => {
  const vorher = wertVon(await takt(), "abos", { plan: "business" });
  const tenantId = await kundeMitKonto("alter_halt", 5);
  await aboAnlegen(tenantId, "sub_alter_halt", "business");
  await laufendesHermes().db.query("UPDATE tenant SET stripe_billing_hold = $2 WHERE id = $1", [tenantId, "payment_failed"]);
  assert.equal(
    wertVon(await takt(), "abos", { plan: "business" }) - vorher,
    1,
    "ein Mandant mit Kopie aktiv zählt trotz gesetztem altem Zahlungs-Halt-Feld",
  );
});
