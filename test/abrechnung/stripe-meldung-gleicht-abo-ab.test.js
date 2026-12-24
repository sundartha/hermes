import { test, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import {
  OTLP_MESSWERTE_TOKEN,
  STRIPE_ABGLEICH_SCHLUESSEL,
  STRIPE_FALSCHES_GEHEIMNIS,
  STRIPE_ROUTEN_GEHEIMNIS,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";

const KUNDE_SUB = "abgleich-kunde";
const MANDANT = `t_${KUNDE_SUB}`;
const KUNDE_MAIL = "kunde@abgleich.invalid";
const STRIPE_KUNDE = "cus_abgleich";
const FREMDER_STRIPE_KUNDE = "cus_gehoert_niemandem";
const STRIPE_BASIS = "https://stripe.abgleich.invalid";
const VORFALL_ADRESSE = "https://vorfall.abgleich.invalid/meldung";
const STARTER_PREIS = "price_starter_abgleich";
const BUSINESS_PREIS = "price_business_abgleich";
const FREMDER_PREIS = "price_fremd_abgleich";
const STRIPE_VERSION = "2026-05-27.dahlia";
const WEBHOOK_PFAD = "/webhooks/stripe";
const ABO_LISTE = "/v1/subscriptions";
const ABO_EINZELN = "/v1/subscriptions/";
const ZAHLUNGSARTEN = "/v1/payment_methods/";
const BEZAHLSEITE_PFAD = "/api/self-service/billing/setup-checkout";
const CHECKOUT_SITZUNGEN = "/v1/checkout/sessions";
const PORTAL_SITZUNGEN = "/v1/billing_portal/sessions";
const PORTAL_ADRESSE = "https://billing.stripe.abgleich.invalid/p/session";
const LOKAL = "127.0.0.1";
const SITZUNG_DAUER_S = 3600;
const MS_PER_S = 1000;
const PERIODENBEGINN = 1767225600;
const PERIODENENDE = 1769904000;
const KUENDIGUNG_ZUM = 1768000000;
const BEGINN_AUS_DER_MELDUNG = 1;
const ENDE_AUS_DER_MELDUNG = 2;
const RECHNUNG_CENT = 1900;
const MELDUNG_ERSTELLT_S = PERIODENBEGINN;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const ZEITFENSTER_UEBERSCHRITTEN_S = 301;
const HTTP_NOT_FOUND = 404;
const HTTP_UNAVAILABLE = 503;
const HTTP_SERVER_ERROR = 500;
const ALT = "sub_abgleich_alt";
const NEU = "sub_abgleich_neu";
const ZWEITES = "sub_abgleich_zwei";
const KARTE = "pm_karte_1";
const ALTE_KARTE = "pm_schon_gebunden";
const AKTIVIERUNGS_ALARM = "[Hermes] Aktivierung wartet auf Provisioning: ";
const NUMMER_EINGEREIHT = { ok: true, wert: { reason: "queued" } };
const NUMMER_ZURUECKGEHALTEN = { ok: false, fehler: "tenant_cap" };
const ABO_KONFLIKT = "hermes.stripe.subscription_conflict";
const EXPORT_INTERVALL_MS = 60_000;

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgTestStore, starteTelemetrie, sendBootstrapAlertSms;

before(async () => {
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgTestStore }, { starteTelemetrie }, { sendBootstrapAlertSms }] =
    await importNachUmgebung(
      { VOICE_TARIFF_DEFAULT_CENTS: "6" },
      () => import("../../src/config.ts"),
      () => import("../../src/wiring/web-login.js"),
      () => import("../../src/app.js"),
      () => import("../../src/kundenkonto/web-auth.js"),
      () => import("../pg-helpers.js"),
      () => import("../../src/utils/telemetrie.ts"),
      () => import("../../src/anrufe/eingang.ts"),
    );
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL,
    stripeApiBase: STRIPE_BASIS,
    stripeStarterPriceId: STARTER_PREIS,
    stripeBusinessPriceId: BUSINESS_PREIS,
    stripeNumberSetupPriceId: "price_einrichtung_abgleich",
    betterstackAlertUrl: VORFALL_ADRESSE,
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  config.auth.sessionSecret = WEB_SITZUNGS_GEHEIMNIS;
  config.server.publicUrl = "https://hermes.abgleich.invalid";
});

function abo({
  id = NEU,
  status = "active",
  preis = STARTER_PREIS,
  kuendigungZumPeriodenende = false,
  kuendigungAm = null,
  zahlungsart = null,
}) {
  return {
    id,
    object: "subscription",
    customer: STRIPE_KUNDE,
    status,
    cancel_at_period_end: kuendigungZumPeriodenende,
    cancel_at: kuendigungAm,
    default_payment_method: zahlungsart,
    latest_invoice: { total: RECHNUNG_CENT },
    items: {
      object: "list",
      data: [
        {
          id: `si_${id}`,
          price: { id: preis },
          current_period_start: PERIODENBEGINN,
          current_period_end: PERIODENENDE,
        },
      ],
    },
  };
}

const karte = (id = KARTE) => ({ id, object: "payment_method", type: "card" });
const stripeFehler = () => Response.json({ error: { message: "Stripe kaputt" } }, { status: HTTP_SERVER_ERROR });
const fristAbgelaufen = () => Promise.reject(new DOMException("Die Frist ist abgelaufen", "TimeoutError"));

function stripeAttrappe({ abos = [], liste = null, zahlungsartArt = null }) {
  const anfragen = [];
  const vorfaelle = [];
  function abosAntwort(adresse, init) {
    const kundeStimmt = adresse.searchParams.get("customer") === STRIPE_KUNDE;
    const alle = adresse.searchParams.get("status") === "all";
    if (!kundeStimmt || !alle) return Response.json({ error: { message: "erwartet customer und status=all" } }, { status: HTTP_BAD_REQUEST });
    if (liste) return liste(adresse, init);
    return Response.json({ object: "list", data: abos, has_more: false });
  }
  const zahlungsartAntwort = (pfad) =>
    zahlungsartArt === null
      ? stripeFehler()
      : Response.json({ id: pfad.slice(ZAHLUNGSARTEN.length), object: "payment_method", type: zahlungsartArt });
  const aboAntwort = (pfad) => {
    const kennung = pfad.slice(ABO_EINZELN.length);
    return Response.json(abos.find((eintrag) => eintrag.id === kennung) ?? abo({ id: kennung }));
  };
  const WEGE = [
    { methode: "GET", passt: (pfad) => pfad === ABO_LISTE, antwort: (_pfad, adresse, init) => abosAntwort(adresse, init) },
    { methode: "GET", passt: (pfad) => pfad === CHECKOUT_SITZUNGEN, antwort: () => Response.json({ object: "list", data: [], has_more: false }) },
    { methode: "POST", passt: (pfad) => pfad === CHECKOUT_SITZUNGEN, antwort: () => Response.json({ id: "cs_abgleich", url: "https://checkout.stripe.abgleich.invalid/c" }) },
    { methode: "POST", passt: (pfad) => pfad === PORTAL_SITZUNGEN, antwort: () => Response.json({ id: "bps_abgleich", url: PORTAL_ADRESSE }) },
    { methode: "GET", passt: (pfad) => pfad.startsWith(ABO_EINZELN), antwort: aboAntwort },
    { methode: "GET", passt: (pfad) => pfad.startsWith(ZAHLUNGSARTEN), antwort: zahlungsartAntwort },
  ];
  function stripeAntwort(adresse, init) {
    const methode = init.method ?? "GET";
    const weg = WEGE.find((kandidat) => kandidat.methode === methode && kandidat.passt(adresse.pathname));
    if (weg) return weg.antwort(adresse.pathname, adresse, init);
    return Response.json({ error: { message: `unerwartet ${methode} ${adresse.pathname}` } }, { status: HTTP_NOT_FOUND });
  }
  async function fetchAttrappe(ziel, init = {}) {
    const adresse = new URL(String(ziel));
    if (adresse.href === VORFALL_ADRESSE) {
      vorfaelle.push(JSON.parse(String(init.body)).text);
      return Response.json({});
    }
    if (adresse.origin !== STRIPE_BASIS) throw new Error(`Testaufbau: unerwartete Anfrage an ${adresse.origin}`);
    anfragen.push({
      methode: init.method ?? "GET",
      pfad: adresse.pathname,
      version: new Headers(init.headers).get("stripe-version"),
    });
    return stripeAntwort(adresse, init);
  }
  return { anfragen, vorfaelle, fetchAttrappe };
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
      { hostname: ziel.hostname, port: ziel.port, path: ziel.pathname, method: methode, headers: kopf },
      (antwort) => antwortLesen(antwort, fertig),
    );
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

async function serverSekunden(basis) {
  const { kopf } = await senden(basis, { methode: "GET", pfad: "/", kopf: {} });
  return Math.floor(Date.parse(kopf.date) / MS_PER_S);
}

async function signiertSenden(basis, meldung, { geheimnis = STRIPE_ROUTEN_GEHEIMNIS, verspaetungS = 0 } = {}) {
  const rumpf = JSON.stringify(meldung);
  const zeit = (await serverSekunden(basis)) - verspaetungS;
  const mac = crypto.createHmac("sha256", geheimnis).update(`${zeit}.${rumpf}`).digest("hex");
  return senden(basis, {
    methode: "POST",
    pfad: WEBHOOK_PFAD,
    kopf: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(rumpf),
      "Stripe-Signature": `t=${zeit},v1=${mac}`,
    },
    rumpf,
  });
}

function bezahlseiteOeffnen(basis, cookie, plan) {
  const rumpf = JSON.stringify({ plan });
  return senden(basis, {
    methode: "POST",
    pfad: BEZAHLSEITE_PFAD,
    kopf: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(rumpf), Cookie: cookie },
    rumpf,
  });
}

async function kundeAnlegen(store, runner, { status, zahlungsart, kopie }) {
  store.load().tenants.push({
    id: MANDANT,
    status: "suspended",
    firstName: "Kunde",
    ownerName: "Kunde Abgleich",
    idpSubject: KUNDE_SUB,
  });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: KUNDE_SUB, email: KUNDE_MAIL });
  if (tenantId !== MANDANT) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${MANDANT}`);
  await store.setTenantStripe(MANDANT, { customerId: STRIPE_KUNDE, paymentMethodId: zahlungsart });
  if (status !== "suspended") await accounts.setStatus(MANDANT, status);
  if (kopie) await store.setTenantSubscription(MANDANT, kopie);
  const sitzung = await webAuth.makeSessions(runner).create({ sub: KUNDE_SUB, tenantId: MANDANT, ttlSeconds: SITZUNG_DAUER_S });
  return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(sitzung.id, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function hermesStarten({ store, runner, provision }) {
  const app = express();
  installGlobalMiddleware({ app, config });
  await wireWebLogin({
    sendeAlarm: sendBootstrapAlertSms,
    app,
    config,
    store,
    audit: () => {},
    provision: async () => provision,
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  return { basis: `http://${LOKAL}:${server.address().port}`, schliessen: () => new Promise((zu) => server.close(zu)) };
}

async function mitHermes(
  { stripe = {}, status = "suspended", zahlungsart = null, kopie = null, provision = NUMMER_EINGEREIHT },
  ablauf,
) {
  const attrappe = stripeAttrappe(stripe);
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = attrappe.fetchAttrappe;
  try {
    const { store, runner } = await makePgTestStore();
    const cookie = await kundeAnlegen(store, runner, { status, zahlungsart, kopie });
    const { basis, schliessen } = await hermesStarten({ store, runner, provision });
    try {
      return await ablauf({
        store,
        runner,
        anfragen: attrappe.anfragen,
        vorfaelle: attrappe.vorfaelle,
        melde: (meldung, signatur) => signiertSenden(basis, meldung, signatur),
        oeffneBezahlseite: (plan) => bezahlseiteOeffnen(basis, cookie, plan),
      });
    } finally {
      await schliessen();
    }
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

function meldung(typ, objekt, kunde = STRIPE_KUNDE) {
  return {
    id: `evt_abgleich_${crypto.randomUUID()}`,
    type: typ,
    created: MELDUNG_ERSTELLT_S,
    data: { object: { ...(kunde ? { customer: kunde } : {}), ...objekt } },
  };
}

const aboGeaendert = (objekt = {}) =>
  meldung("customer.subscription.updated", { object: "subscription", id: NEU, ...objekt });
const aboAngelegt = (kennung) => meldung("customer.subscription.created", { object: "subscription", id: kennung, status: "active" });
const aboGeloescht = (kennung) =>
  meldung("customer.subscription.deleted", { object: "subscription", id: kennung, status: "canceled" });

async function mandantenstatus(h) {
  return h.runner.withClient(async (client) => {
    const { rows } = await client.query("SELECT status, suspended_at FROM tenant WHERE id = $1", [MANDANT]);
    return rows[0];
  });
}

async function gebundeneZahlart(h) {
  return (await h.store.aboGelesen(MANDANT)).stripe;
}

async function stand(h) {
  return {
    kopie: (await h.store.tenantSubscription(MANDANT)),
    zahlungsart: await gebundeneZahlart(h),
    status: (await mandantenstatus(h)).status,
  };
}

const AKTIVE_KOPIE = Object.freeze({ zustand: "aktiv", subscriptionId: NEU, planSlug: "starter" });
const AKTIV_MIT_KOPIE = Object.freeze({ status: "active", kopie: AKTIVE_KOPIE });

function alleMitVersion(anfragen) {
  assert.ok(anfragen.length > 0, "Hermes hat Stripe gefragt");
  for (const { methode, pfad, version } of anfragen)
    assert.equal(version, STRIPE_VERSION, `${methode} ${pfad} trägt die Kopfzeile Stripe-Version ${STRIPE_VERSION}`);
}

function istAktivWieBeiStripe(kopie) {
  assert.equal(kopie.zustand, "aktiv", "Kopie hat den Zustand aktiv");
  assert.equal(kopie.subscriptionId, NEU);
  assert.equal(kopie.planSlug, "starter");
  assert.equal(kopie.currentPeriodStart, PERIODENBEGINN);
  assert.equal(kopie.currentPeriodEnd, PERIODENENDE);
  assert.equal(kopie.endetAm ?? null, null, "endet am ist leer");
}

test("Kriterium 2 und 12: eine Meldung weckt Hermes, die Kopie kommt aus dem Abo bei Stripe, jede Anfrage trägt die feste API-Version", async () => {
  await mitHermes({ stripe: { abos: [abo({})] } }, async (h) => {
    const antwort = await h.melde(aboGeaendert({ status: "active" }));
    assert.equal(antwort.status, HTTP_OK);
    istAktivWieBeiStripe((await h.store.tenantSubscription(MANDANT)));
    assert.equal((await mandantenstatus(h)).status, "active");
    assert.ok(
      h.anfragen.some(({ methode, pfad }) => methode === "GET" && pfad === "/v1/subscriptions"),
      "Hermes liest die Abo-Liste des Kunden bei Stripe",
    );
    alleMitVersion(h.anfragen);
  });
});

test("Kriterium 2: der Inhalt der Meldung zählt nicht, eine Meldung mit status canceled ergibt aktiv, solange Stripe active liefert", async () => {
  await mitHermes({ stripe: { abos: [abo({})] } }, async (h) => {
    const inhalt = {
      status: "canceled",
      cancel_at_period_end: true,
      default_payment_method: "pm_aus_der_meldung",
      items: { data: [{ price: { id: BUSINESS_PREIS }, current_period_start: BEGINN_AUS_DER_MELDUNG, current_period_end: ENDE_AUS_DER_MELDUNG }] },
    };
    assert.equal((await h.melde(aboGeaendert(inhalt))).status, HTTP_OK);
    istAktivWieBeiStripe((await h.store.tenantSubscription(MANDANT)));
    assert.equal((await mandantenstatus(h)).status, "active");
    assert.notEqual((await gebundeneZahlart(h)).paymentMethodId, "pm_aus_der_meldung");
  });
});

test("Kriterium 3a: dieselbe Meldung zweimal ergibt zweimal 200 und dieselbe Kopie", async () => {
  await mitHermes({ stripe: { abos: [abo({})] } }, async (h) => {
    const dieselbe = aboGeaendert({ status: "active" });
    assert.equal((await h.melde(dieselbe)).status, HTTP_OK);
    const nachErster = await stand(h);
    assert.equal((await h.melde(dieselbe)).status, HTTP_OK);
    assert.deepEqual(await stand(h), nachErster);
    istAktivWieBeiStripe(nachErster.kopie);
  });
});

for (const [reihenfolge, meldungen] of [
  ["erst Ende des alten, dann Anlage des neuen Abos", () => [aboGeloescht(ALT), aboAngelegt(NEU)]],
  ["erst Anlage des neuen, dann Ende des alten Abos", () => [aboAngelegt(NEU), aboGeloescht(ALT)]],
]) {
  test(`Kriterium 3b: ${reihenfolge} ergibt aktiv mit dem neuen Abo`, async () => {
    const abos = [abo({ id: ALT, status: "canceled" }), abo({ id: NEU })];
    await mitHermes({ stripe: { abos } }, async (h) => {
      for (const eine of meldungen()) assert.equal((await h.melde(eine)).status, HTTP_OK);
      istAktivWieBeiStripe((await h.store.tenantSubscription(MANDANT)));
      assert.equal((await mandantenstatus(h)).status, "active");
    });
  });
}

test("Kriterium 3c: eine Meldung zum alten, beendeten Abo bei neuem laufendem Abo ergibt aktiv mit dem neuen Abo", async () => {
  const abos = [abo({ id: ALT, status: "canceled" }), abo({ id: NEU })];
  await mitHermes({ stripe: { abos }, status: "active", kopie: { zustand: "aktiv", subscriptionId: ALT, planSlug: "starter" } }, async (h) => {
    assert.equal((await h.melde(aboGeloescht(ALT))).status, HTTP_OK);
    istAktivWieBeiStripe((await h.store.tenantSubscription(MANDANT)));
    assert.equal((await mandantenstatus(h)).status, "active");
  });
});

for (const [fall, liste] of [
  ["Status 500", stripeFehler],
  ["keine Antwort innerhalb der Frist", fristAbgelaufen],
]) {
  test(`Kriterium 4: Stripe antwortet auf die Abo-Liste mit ${fall}, die Route antwortet 503 und nichts ändert sich`, async () => {
    await mitHermes({ stripe: { liste }, ...AKTIV_MIT_KOPIE }, async (h) => {
      const vorher = await stand(h);
      const antwort = await h.melde(aboGeloescht(NEU));
      assert.equal(antwort.status, HTTP_UNAVAILABLE, "Stripe soll die Meldung wiederholen");
      assert.deepEqual(antwort.koerper, { error: "event_not_applied" });
      assert.deepEqual(await stand(h), vorher, "Kopie, Zahlungsart und Mandantenstatus feldgleich");
    });
  });
}

for (const [fall, abos] of [
  ["eine leere Liste", []],
  ["einen unbekannten Status", [abo({ status: "bogus", zahlungsart: karte() })]],
  ["einen fremden Preis", [abo({ preis: FREMDER_PREIS, zahlungsart: karte() })]],
]) {
  test(`Kriterium 4 und 15: Stripe liefert ${fall}, die Route antwortet 200, ein aktiver Kunde bleibt aktiv, nichts wird gebunden`, async () => {
    await mitHermes({ stripe: { abos }, ...AKTIV_MIT_KOPIE }, async (h) => {
      const vorher = await stand(h);
      assert.equal((await h.melde(aboGeloescht(NEU))).status, HTTP_OK);
      assert.deepEqual(await stand(h), vorher, "Kopie, Zahlungsart und Mandantenstatus feldgleich");
      assert.equal((await h.store.tenantSubscription(MANDANT)).zustand, "aktiv", "der Kunde bleibt aktiv");
    });
  });
}

test("Kriterium 5: Stripe liefert für das Abo aus der Kopie canceled, der Zustand wird beendet und der Mandant gesperrt", async () => {
  const abos = [abo({ id: ALT, status: "canceled" })];
  await mitHermes({ stripe: { abos }, status: "active", kopie: { zustand: "aktiv", subscriptionId: ALT, planSlug: "starter" } }, async (h) => {
    assert.equal((await h.melde(aboGeaendert({ id: ALT, status: "active" }))).status, HTTP_OK);
    const kopie = (await h.store.tenantSubscription(MANDANT));
    assert.equal(kopie.zustand, "beendet", "Kopie hat den Zustand beendet");
    assert.equal(kopie.subscriptionId, ALT, "die Kopie behält die Kennung des beendeten Abos");
    const { status, suspended_at: gesperrtSeit } = await mandantenstatus(h);
    assert.equal(status, "suspended");
    assert.ok(gesperrtSeit, "suspended_at ist gesetzt");
  });
});

test("Kriterium 5: Stripe liefert nur ein anderes, beendetes Abo und kein laufendes, Kopie und Mandantenstatus bleiben", async () => {
  const abos = [abo({ id: ALT, status: "canceled" })];
  await mitHermes({ stripe: { abos }, ...AKTIV_MIT_KOPIE }, async (h) => {
    const vorher = await stand(h);
    assert.equal((await h.melde(aboGeloescht(NEU))).status, HTTP_OK);
    assert.deepEqual(await stand(h), vorher, "Kopie und Mandantenstatus feldgleich");
  });
});

for (const [fall, kuendigung, endetAm] of [
  ["Kündigung zum Periodenende", { kuendigungZumPeriodenende: true }, PERIODENENDE],
  ["Kündigung zu einem Zeitpunkt", { kuendigungAm: KUENDIGUNG_ZUM }, KUENDIGUNG_ZUM],
]) {
  test(`Kriterium 6: ${fall} steht als endet am in der Kopie, der Zustand bleibt aktiv`, async () => {
    await mitHermes({ stripe: { abos: [abo(kuendigung)] }, ...AKTIV_MIT_KOPIE }, async (h) => {
      assert.equal((await h.melde(aboGeaendert({ cancel_at_period_end: false, cancel_at: null }))).status, HTTP_OK);
      const kopie = (await h.store.tenantSubscription(MANDANT));
      assert.equal(kopie.endetAm, endetAm, `endet am ist ${endetAm}`);
      assert.equal(kopie.zustand, "aktiv");
    });
  });
}

test("Kriterium 6: ohne Kündigung bei Stripe ist endet am leer, auch wenn die Meldung eine Kündigung nennt", async () => {
  await mitHermes({ stripe: { abos: [abo({})] }, status: "active", kopie: { ...AKTIVE_KOPIE, endetAm: KUENDIGUNG_ZUM } }, async (h) => {
    assert.equal((await h.melde(aboGeaendert({ cancel_at_period_end: true, cancel_at: KUENDIGUNG_ZUM }))).status, HTTP_OK);
    const kopie = (await h.store.tenantSubscription(MANDANT));
    assert.equal(kopie.zustand, "aktiv", "Kopie hat den Zustand aktiv");
    assert.equal(kopie.endetAm ?? null, null, "endet am ist leer");
  });
});

const SUCHT_BEZAHLTEN_KAUF = `GET ${CHECKOUT_SITZUNGEN}`;

for (const [fall, kunde, erlaubt] of [
  ["ohne Kunden", null, []],
  ["mit einer Kundenkennung, die keinem Mandanten gehört und zu der es keinen bezahlten Kauf gibt", FREMDER_STRIPE_KUNDE, [SUCHT_BEZAHLTEN_KAUF]],
]) {
  test(`Kriterium 7: eine Meldung ${fall} ergibt 200, höchstens die Suche nach einem Kauf bei Stripe und keine Änderung`, async () => {
    await mitHermes({ stripe: { abos: [abo({ status: "canceled" })] }, ...AKTIV_MIT_KOPIE }, async (h) => {
      const vorher = await stand(h);
      const ohneKunde = meldung(
        "customer.subscription.deleted",
        { object: "subscription", id: NEU, status: "canceled", metadata: { tenant_ref: MANDANT } },
        kunde,
      );
      assert.equal((await h.melde(ohneKunde)).status, HTTP_OK);
      const weitere = h.anfragen.map(({ methode, pfad }) => `${methode} ${pfad}`).filter((anfrage) => !erlaubt.includes(anfrage));
      assert.deepEqual(weitere, [], "keine weitere Anfrage an Stripe");
      assert.deepEqual(await stand(h), vorher, "keine Änderung");
    });
  });
}

test("Kriterium 9: Stripe liefert zwei laufende Abos, die Route antwortet 200 und die Kopie bleibt feldgleich", async () => {
  const abos = [abo({ zahlungsart: karte() }), abo({ id: ZWEITES, status: "past_due", preis: BUSINESS_PREIS, zahlungsart: karte() })];
  await mitHermes({ stripe: { abos }, ...AKTIV_MIT_KOPIE }, async (h) => {
    const vorher = await stand(h);
    assert.equal((await h.melde(aboGeloescht(NEU))).status, HTTP_OK);
    assert.deepEqual(await stand(h), vorher, "Kopie, Zahlungsart und Mandantenstatus feldgleich");
  });
});

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const zahl = (punkt) => Number(punkt.asInt ?? punkt.asDouble);

async function konflikteGezaehlt({ telemetrie, empfaenger }) {
  await telemetrie.spuele();
  const letzter = empfaenger.exporte.at(-1) ?? { resourceMetrics: [] };
  const punkte = metrikenVon(letzter)
    .filter((m) => m.name === ABO_KONFLIKT && m.sum)
    .flatMap((m) => m.sum.dataPoints);
  return punkte.reduce((summe, punkt) => summe + zahl(punkt), 0);
}

async function mitMessung(lauf) {
  const empfaenger = await startEmpfaenger();
  try {
    const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: OTLP_MESSWERTE_TOKEN, intervallMs: EXPORT_INTERVALL_MS });
    try {
      return await lauf({ telemetrie, empfaenger });
    } finally {
      await telemetrie.stoppe();
    }
  } finally {
    await empfaenger.stop();
  }
}

test("Kriterium 9: Stripe liefert zwei laufende Abos, die Kennzahl hermes.stripe.subscription_conflict steigt um genau 1", async () => {
  const abos = [abo({}), abo({ id: ZWEITES, status: "past_due", preis: BUSINESS_PREIS })];
  await mitMessung(async (messung) => {
    await mitHermes({ stripe: { abos: [abos[0]] }, ...AKTIV_MIT_KOPIE }, async (h) => {
      assert.equal((await h.melde(aboGeaendert())).status, HTTP_OK);
    });
    const vorher = await konflikteGezaehlt(messung);
    assert.equal(vorher, 0, "ein einziges laufendes Abo zählt keinen Konflikt");
    await mitHermes({ stripe: { abos }, ...AKTIV_MIT_KOPIE }, async (h) => {
      const vorherStand = await stand(h);
      assert.equal((await h.melde(aboGeloescht(NEU))).status, HTTP_OK);
      assert.deepEqual(await stand(h), vorherStand, "Kopie, Zahlungsart und Mandantenstatus feldgleich");
    });
    assert.equal(await konflikteGezaehlt(messung), vorher + 1, `${ABO_KONFLIKT} steigt bei zwei laufenden Abos um genau 1`);
  });
});

for (const [fall, status, zustand] of [
  ["aktiv", "active", "aktiv"],
  ["zahlung_offen", "past_due", "zahlung_offen"],
]) {
  test(`Kriterium 15: bei Zustand ${fall} bindet der Abgleich die Zahlungsart aus dem Abo bei Stripe`, async () => {
    await mitHermes({ stripe: { abos: [abo({ status, zahlungsart: karte() })] } }, async (h) => {
      assert.equal((await h.melde(aboGeaendert({ default_payment_method: null }))).status, HTTP_OK);
      assert.equal((await h.store.tenantSubscription(MANDANT)).zustand, zustand);
      const { paymentMethodId, paymentMethodType } = (await gebundeneZahlart(h));
      assert.equal(paymentMethodId, KARTE, `${KARTE} ist am Mandanten gebunden`);
      assert.equal(paymentMethodType, "card");
    });
  });
}

test("Kriterium 15: die Meldung bindet die Zahlungsart aus dem Abo am Mandanten", async () => {
  await mitHermes({ stripe: { abos: [abo({ zahlungsart: karte() })] } }, async (h) => {
    assert.equal((await h.melde(aboGeaendert())).status, HTTP_OK);
    assert.equal((await gebundeneZahlart(h)).paymentMethodId, KARTE, `${KARTE} ist am Mandanten gebunden`);
  });
});

test("Kriterium 15: eine schon gebundene Zahlungsart bleibt, auch wenn Stripe eine andere liefert", async () => {
  await mitHermes({ stripe: { abos: [abo({ zahlungsart: karte() })] }, zahlungsart: ALTE_KARTE }, async (h) => {
    const vorher = (await gebundeneZahlart(h));
    assert.equal((await h.melde(aboGeaendert())).status, HTTP_OK);
    assert.equal((await h.store.tenantSubscription(MANDANT)).zustand, "aktiv", "Kopie hat den Zustand aktiv");
    assert.deepEqual((await gebundeneZahlart(h)), vorher, "die gebundene Zahlungsart bleibt");
    assert.equal((await gebundeneZahlart(h)).paymentMethodId, ALTE_KARTE);
  });
});

test("Kriterium 15: bei beendet wird keine Zahlungsart gebunden", async () => {
  const abos = [abo({ id: ALT, status: "canceled", zahlungsart: karte() })];
  await mitHermes({ stripe: { abos }, status: "active", kopie: { zustand: "aktiv", subscriptionId: ALT, planSlug: "starter" } }, async (h) => {
    assert.equal((await h.melde(aboGeloescht(ALT))).status, HTTP_OK);
    assert.equal((await h.store.tenantSubscription(MANDANT)).zustand, "beendet", "Kopie hat den Zustand beendet");
    assert.equal((await gebundeneZahlart(h)).paymentMethodId, null, "keine Zahlungsart gebunden");
  });
});

test("Kriterium 15: fehlt der Typ im Abo, fragt Hermes ihn bei Stripe nach", async () => {
  await mitHermes({ stripe: { abos: [abo({ zahlungsart: KARTE })], zahlungsartArt: "card" } }, async (h) => {
    assert.equal((await h.melde(aboGeaendert())).status, HTTP_OK);
    const { paymentMethodId, paymentMethodType } = (await gebundeneZahlart(h));
    assert.equal(paymentMethodId, KARTE, `${KARTE} ist am Mandanten gebunden`);
    assert.equal(paymentMethodType, "card", "der Typ kommt aus der Nachfrage bei Stripe");
    assert.ok(h.anfragen.some(({ pfad }) => pfad === `/v1/payment_methods/${KARTE}`), "Hermes fragt den Typ nach");
  });
});

test("Kriterium 15: scheitert die Nachfrage nach dem Typ, wird die Zahlungsart ohne Typ gebunden", async () => {
  await mitHermes({ stripe: { abos: [abo({ zahlungsart: KARTE })], zahlungsartArt: null } }, async (h) => {
    assert.equal((await h.melde(aboGeaendert())).status, HTTP_OK);
    const { paymentMethodId, paymentMethodType } = (await gebundeneZahlart(h));
    assert.equal(paymentMethodId, KARTE, `${KARTE} ist am Mandanten gebunden`);
    assert.equal(paymentMethodType, null);
  });
});

test("Kriterium 16a: leere Kopie mit Abo-Kennung (Bestand) bekommt das Kundenportal, bei Stripe entsteht keine Checkout-Session", async () => {
  await mitHermes({ status: "active", zahlungsart: ALTE_KARTE, kopie: { subscriptionId: ALT, planSlug: "starter" } }, async (h) => {
    const antwort = await h.oeffneBezahlseite("starter");
    assert.equal(antwort.status, HTTP_OK);
    assert.deepEqual(antwort.koerper, { url: PORTAL_ADRESSE });
    assert.equal(h.anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad === CHECKOUT_SITZUNGEN).length, 0);
  });
});

test("Kriterium 16a und 12: Kopie beendet bekommt kein Kundenportal, die Bezahlseite für das neue Abo entsteht bei Stripe mit fester API-Version", async () => {
  await mitHermes({ status: "suspended", zahlungsart: ALTE_KARTE, kopie: { zustand: "beendet", subscriptionId: ALT, planSlug: "starter" } }, async (h) => {
    const antwort = await h.oeffneBezahlseite("starter");
    assert.equal(antwort.status, HTTP_OK, `Kopie beendet heißt kein laufendes Abo (${JSON.stringify(antwort.koerper)})`);
    assert.equal(h.anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad === CHECKOUT_SITZUNGEN).length, 1);
    assert.equal(h.anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad === PORTAL_SITZUNGEN).length, 0);
    alleMitVersion(h.anfragen);
  });
});

const aktivierungsAlarme = (vorfaelle) => vorfaelle.filter((text) => text.startsWith(AKTIVIERUNGS_ALARM));

test("Kriterium 17: Abgleich ergibt aktiv, die Nummer lässt sich nicht einrichten, genau ein Alarm nennt den Mandanten", async () => {
  await mitHermes({ stripe: { abos: [abo({})] }, provision: NUMMER_ZURUECKGEHALTEN }, async (h) => {
    assert.equal((await h.melde(aboGeaendert({ status: "canceled" }))).status, HTTP_OK);
    assert.equal((await h.store.tenantSubscription(MANDANT)).zustand, "aktiv", "Kopie hat den Zustand aktiv");
    const alarme = aktivierungsAlarme(h.vorfaelle);
    assert.equal(alarme.length, 1, "genau ein Alarm Aktivierung wartet auf Provisioning");
    assert.match(alarme[0], new RegExp(`tenant=${MANDANT} provision=withheld:tenant_cap`));
  });
});

for (const [fall, stripe, provision] of [
  ["erfolgreicher Aktivierung", { abos: [abo({})] }, NUMMER_EINGEREIHT],
  ["weiß nicht", { abos: [] }, NUMMER_ZURUECKGEHALTEN],
  ["zahlung_offen", { abos: [abo({ status: "past_due" })] }, NUMMER_ZURUECKGEHALTEN],
  ["beendet", { abos: [abo({ status: "canceled" })] }, NUMMER_ZURUECKGEHALTEN],
]) {
  test(`Kriterium 17: bei ${fall} gibt es keinen Alarm Aktivierung wartet auf Provisioning`, async () => {
    await mitHermes({ stripe, provision }, async (h) => {
      assert.equal((await h.melde(aboAngelegt(NEU))).status, HTTP_OK);
      assert.deepEqual(aktivierungsAlarme(h.vorfaelle), []);
      assert.ok(
        h.anfragen.some(({ methode, pfad }) => methode === "GET" && pfad === "/v1/subscriptions"),
        "Hermes liest die Abo-Liste des Kunden bei Stripe",
      );
    });
  });
}

for (const [fall, signatur] of [
  ["falscher Signatur", { geheimnis: STRIPE_FALSCHES_GEHEIMNIS }],
  ["abgelaufenem Zeitstempel", { verspaetungS: ZEITFENSTER_UEBERSCHRITTEN_S }],
]) {
  test(`Eine Meldung mit ${fall} wird mit 400 invalid_signature abgelehnt und löst keine Anfrage an Stripe aus`, async () => {
    await mitHermes({ stripe: { abos: [abo({ status: "canceled" })] }, ...AKTIV_MIT_KOPIE }, async (h) => {
      const vorher = await stand(h);
      const antwort = await h.melde(aboGeloescht(NEU), signatur);
      assert.equal(antwort.status, HTTP_BAD_REQUEST);
      assert.deepEqual(antwort.koerper, { error: "invalid_signature" });
      assert.deepEqual(h.anfragen, [], "keine Anfrage an Stripe");
      assert.deepEqual(await stand(h), vorher);
    });
  });
}
