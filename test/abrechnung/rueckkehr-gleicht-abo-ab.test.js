import { after, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";

const STRIPE_BASIS = "https://stripe.rueckkehr.invalid";
const STARTER_PREIS = "price_starter_rueckkehr";
const BUSINESS_PREIS = "price_business_rueckkehr";
const ABO_LISTE = "/v1/subscriptions";
const ZAHLUNGSARTEN = "/v1/payment_methods/";
const RUECKKEHR_PFAD = "/api/self-service/billing/return";
const BEZAHLSEITE = "cs_test_1";
const LOKAL = "127.0.0.1";
const SITZUNG_DAUER_S = 3600;
const PERIODENBEGINN = 1767225600;
const PERIODENENDE = 1769904000;
const RECHNUNG_CENT = 1900;
const HTTP_FOUND = 302;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const KARTE = "pm_karte_1";
const ALTE_KARTE = "pm_schon_gebunden";
const NUMMER_EINGEREIHT = { ok: true, wert: { reason: "queued" } };

const [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgTestStore }] = await importNachUmgebung(
  { VOICE_TARIFF_DEFAULT_CENTS: "6" },
  () => import("../../src/config.ts"),
  () => import("../../src/wiring/web-login.js"),
  () => import("../../src/app.js"),
  () => import("../../src/kundenkonto/web-auth.js"),
  () => import("../pg-helpers.js"),
);
Object.assign(config.billing, {
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL,
  stripeApiBase: STRIPE_BASIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: BUSINESS_PREIS,
});
Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
config.auth.sessionSecret = WEB_SITZUNGS_GEHEIMNIS;

const aboVon = (stripeKunde) => `sub_neu_${stripeKunde}`;

function abo(stripeKunde, { status = "active", zahlungsart = null }) {
  const id = aboVon(stripeKunde);
  return {
    id,
    object: "subscription",
    customer: stripeKunde,
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: zahlungsart,
    latest_invoice: { total: RECHNUNG_CENT },
    items: {
      object: "list",
      data: [{ id: `si_${id}`, price: { id: STARTER_PREIS }, current_period_start: PERIODENBEGINN, current_period_end: PERIODENENDE }],
    },
  };
}

const karte = (id = KARTE) => ({ id, object: "payment_method", type: "card" });
const stripeFehler = () => Response.json({ error: { message: "Stripe kaputt" } }, { status: HTTP_SERVER_ERROR });
const fristAbgelaufen = () => Promise.reject(new DOMException("Die Frist ist abgelaufen", "TimeoutError"));

function stripeAttrappe() {
  const bestaende = new Map();
  const gelesen = [];
  function abosAntwort(adresse) {
    const stripeKunde = adresse.searchParams.get("customer");
    const bestand = bestaende.get(stripeKunde);
    const alle = adresse.searchParams.get("status") === "all";
    if (!bestand || !alle) return Response.json({ error: { message: "erwartet customer und status=all" } }, { status: HTTP_BAD_REQUEST });
    gelesen.push(stripeKunde);
    if (bestand.liste) return bestand.liste();
    return Response.json({ object: "list", data: bestand.abos.map((angaben) => abo(stripeKunde, angaben)), has_more: false });
  }
  const WEGE = [
    { methode: "GET", passt: (pfad) => pfad === ABO_LISTE, antwort: abosAntwort },
    { methode: "GET", passt: (pfad) => pfad.startsWith(ZAHLUNGSARTEN), antwort: stripeFehler },
  ];
  async function fetchAttrappe(ziel, init = {}) {
    const adresse = new URL(String(ziel));
    if (adresse.origin !== STRIPE_BASIS) throw new Error(`Testaufbau: unerwartete Anfrage an ${adresse.origin}`);
    const methode = init.method ?? "GET";
    const weg = WEGE.find((kandidat) => kandidat.methode === methode && kandidat.passt(adresse.pathname));
    if (weg) return weg.antwort(adresse);
    return Response.json({ error: { message: `unerwartet ${methode} ${adresse.pathname}` } }, { status: HTTP_NOT_FOUND });
  }
  return { bestaende, gelesen, fetchAttrappe };
}

function antwortLesen(antwort, fertig) {
  const teile = [];
  antwort.on("data", (teil) => teile.push(teil));
  antwort.on("end", () => {
    const text = Buffer.concat(teile).toString("utf8");
    const istJson = (antwort.headers["content-type"] ?? "").includes("application/json");
    fertig({ status: antwort.statusCode, kopf: antwort.headers, koerper: istJson ? JSON.parse(text) : text });
  });
}

function senden(basis, { methode, pfad, kopf, rumpf }) {
  const ziel = new URL(`${basis}${pfad}`);
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist(
      { hostname: ziel.hostname, port: ziel.port, path: `${ziel.pathname}${ziel.search}`, method: methode, headers: kopf },
      (antwort) => antwortLesen(antwort, fertig),
    );
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

const zurueckkehren = (basis, cookie, plan) =>
  senden(basis, { methode: "GET", pfad: `${RUECKKEHR_PFAD}?session_id=${BEZAHLSEITE}&plan=${plan}`, kopf: { Cookie: cookie } });

async function hermesStarten({ store, runner }) {
  const app = express();
  installGlobalMiddleware({ app, config });
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config,
    store,
    audit: () => {},
    provision: async () => NUMMER_EINGEREIHT,
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  return { basis: `http://${LOKAL}:${server.address().port}`, schliessen: () => new Promise((zu) => server.close(zu)) };
}

const attrappe = stripeAttrappe();
globalThis.fetch = attrappe.fetchAttrappe;
const { store, runner } = await makePgTestStore();
const { basis, schliessen } = await hermesStarten({ store, runner });
after(schliessen);

let kunden = 0;

async function kundeMitAbo({ abos = [], liste = null, zahlungsart = null }) {
  kunden += 1;
  const sub = `rueckkehr-kunde-${kunden}`;
  const stripeKunde = `cus_rueckkehr_${kunden}`;
  attrappe.bestaende.set(stripeKunde, { abos, liste });
  const { tenantId: mandant } = await webAuth.makeAccounts(runner).upsertOnFirstLogin({ sub, email: `${sub}@rueckkehr.invalid` });
  await store.setTenantStripe(mandant, { customerId: stripeKunde, paymentMethodId: zahlungsart });
  const sitzung = await webAuth.makeSessions(runner).create({ sub, tenantId: mandant, ttlSeconds: SITZUNG_DAUER_S });
  const cookie = `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(sitzung.id, WEB_SITZUNGS_GEHEIMNIS))}`;
  return { mandant, stripeKunde, kehreZurueck: (plan = "starter") => zurueckkehren(basis, cookie, plan) };
}

const mandantenstatus = ({ mandant }) =>
  runner.withClient(async (client) => {
    const { rows } = await client.query("SELECT status FROM tenant WHERE id = $1", [mandant]);
    return rows[0].status;
  });

const abokopie = ({ mandant }) => store.tenantSubscription(mandant);

const gebundeneZahlart = async ({ mandant }) => (await store.aboGelesen(mandant)).stripe;

const stand = async (kunde) => ({ kopie: await abokopie(kunde), zahlungsart: await gebundeneZahlart(kunde), status: await mandantenstatus(kunde) });

async function istAktivWieBeiStripe(kunde) {
  const kopie = await abokopie(kunde);
  assert.equal(kopie.zustand, "aktiv", "Kopie hat den Zustand aktiv");
  assert.equal(kopie.subscriptionId, aboVon(kunde.stripeKunde));
  assert.equal(kopie.planSlug, "starter");
  assert.equal(kopie.currentPeriodStart, PERIODENBEGINN);
  assert.equal(kopie.currentPeriodEnd, PERIODENENDE);
  assert.equal(kopie.endetAm ?? null, null, "endet am ist leer");
}

test("Kriterium 10: Rückkehr ohne jede Stripe-Meldung, Stripe liefert active, die Kopie kommt aus dem Abo und die Weiterleitung geht auf Erfolg", async () => {
  const kunde = await kundeMitAbo({ abos: [{}] });
  const antwort = await kunde.kehreZurueck();
  assert.equal(antwort.status, HTTP_FOUND);
  fuehrtAuf(antwort.kopf.location, mitTarif(ZIEL.FERTIG, "starter"), "die Rückkehr leitet auf den Erfolgsweg");
  await istAktivWieBeiStripe(kunde);
  assert.equal(await mandantenstatus(kunde), "active");
  assert.ok(attrappe.gelesen.includes(kunde.stripeKunde), "Hermes liest die Abo-Liste des Kunden bei Stripe");
});

for (const [fall, liste] of [
  ["Status 500", stripeFehler],
  ["keiner Antwort innerhalb der Frist", fristAbgelaufen],
]) {
  test(`Kriterium 10: antwortet Stripe mit ${fall}, bleibt alles feldgleich und die Weiterleitung fordert nicht zum erneuten Kauf auf`, async () => {
    const kunde = await kundeMitAbo({ liste });
    const vorher = await stand(kunde);
    const antwort = await kunde.kehreZurueck();
    assert.equal(antwort.status, HTTP_FOUND);
    fuehrtAuf(antwort.kopf.location, mitTarif(ZIEL.GLEICH, "starter"), "der Kunde hat vielleicht bezahlt, die Rückkehr meldet die Zahlung als in Arbeit");
    assert.deepEqual(await stand(kunde), vorher);
  });
}

test("Kriterium 10: ein Tarif im Parameter plan, der nicht zum Abo bei Stripe passt, ändert nichts, es gilt der Tarif von Stripe", async () => {
  const kunde = await kundeMitAbo({ abos: [{}] });
  const antwort = await kunde.kehreZurueck("business");
  fuehrtAuf(antwort.kopf.location, mitTarif(ZIEL.FERTIG, "business"), "die Rückkehr leitet auf den Erfolgsweg");
  await istAktivWieBeiStripe(kunde);
});

test("Kriterium 10: liefert Stripe keine Abos (weiß nicht), bleibt alles feldgleich und die Weiterleitung geht auf den Fehlschlag-Weg", async () => {
  const kunde = await kundeMitAbo({ abos: [] });
  const vorher = await stand(kunde);
  const antwort = await kunde.kehreZurueck();
  fuehrtAuf(antwort.kopf.location, mitTarif(ZIEL.FEHLGESCHLAGEN, "starter"), "ohne Abo bei Stripe leitet die Rückkehr auf den Fehlschlag-Weg");
  assert.deepEqual(await stand(kunde), vorher);
});

test("Szenario: die Rückkehr nach einer schon abgeglichenen Rückkehr ändert die Kopie nicht mehr und leitet auf Erfolg", async () => {
  const kunde = await kundeMitAbo({ abos: [{ zahlungsart: karte() }] });
  fuehrtAuf((await kunde.kehreZurueck()).kopf.location, mitTarif(ZIEL.FERTIG, "starter"), "die erste Rückkehr leitet auf den Erfolgsweg");
  const nachErster = await stand(kunde);
  fuehrtAuf((await kunde.kehreZurueck()).kopf.location, mitTarif(ZIEL.FERTIG, "starter"), "die zweite Rückkehr leitet auf den Erfolgsweg");
  assert.deepEqual(await stand(kunde), nachErster);
});

test("Kriterium 15: die Rückkehr bindet die Zahlungsart aus dem Abo", async () => {
  const kunde = await kundeMitAbo({ abos: [{ zahlungsart: karte() }] });
  fuehrtAuf((await kunde.kehreZurueck()).kopf.location, mitTarif(ZIEL.FERTIG, "starter"), "die Rückkehr leitet auf den Erfolgsweg");
  const { paymentMethodId, paymentMethodType } = await gebundeneZahlart(kunde);
  assert.equal(paymentMethodId, KARTE, `${KARTE} ist nach der Rückkehr am Mandanten gebunden`);
  assert.equal(paymentMethodType, "card");
});

test("Kriterium 15: bei zahlung_offen bindet die Rückkehr die Zahlungsart und fordert nicht zum erneuten Kauf auf", async () => {
  const kunde = await kundeMitAbo({ abos: [{ status: "past_due", zahlungsart: karte() }] });
  const antwort = await kunde.kehreZurueck();
  fuehrtAuf(antwort.kopf.location, mitTarif(ZIEL.GLEICH, "starter"), "eine offene Zahlung ist weder Erfolg noch Fehlschlag");
  assert.equal((await abokopie(kunde)).zustand, "zahlung_offen");
  assert.equal((await gebundeneZahlart(kunde)).paymentMethodId, KARTE, `${KARTE} ist am Mandanten gebunden`);
});

test("Kriterium 15: eine schon gebundene Zahlungsart bleibt bei der Rückkehr, auch wenn Stripe eine andere liefert", async () => {
  const kunde = await kundeMitAbo({ abos: [{ zahlungsart: karte() }], zahlungsart: ALTE_KARTE });
  const vorher = await gebundeneZahlart(kunde);
  fuehrtAuf((await kunde.kehreZurueck()).kopf.location, mitTarif(ZIEL.FERTIG, "starter"), "die Rückkehr leitet auf den Erfolgsweg");
  assert.equal((await abokopie(kunde)).zustand, "aktiv", "Kopie hat den Zustand aktiv");
  assert.deepEqual(await gebundeneZahlart(kunde), vorher, "die gebundene Zahlungsart bleibt");
});
