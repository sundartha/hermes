import { test, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const KUNDE_SUB = "rueckkehr-kunde";
const MANDANT = `t_${KUNDE_SUB}`;
const KUNDE_MAIL = "kunde@rueckkehr.invalid";
const STRIPE_KUNDE = "cus_rueckkehr";
const STRIPE_BASIS = "https://stripe.rueckkehr.invalid";
const STARTER_PREIS = "price_starter_rueckkehr";
const BUSINESS_PREIS = "price_business_rueckkehr";
const ABO_LISTE = "/v1/subscriptions";
const ZAHLUNGSARTEN = "/v1/payment_methods/";
const RUECKKEHR_PFAD = "/api/self-service/billing/return";
const ABO_PFAD = "/api/self-service/billing/subscribe";
const BEZAHLSEITE = "cs_test_1";
const ERFOLG = "/app?sub=ok";
const FEHLSCHLAG = "/app?sub=failed";
const LOKAL = "127.0.0.1";
const SITZUNG_DAUER_S = 3600;
const PERIODENBEGINN = 1767225600;
const PERIODENENDE = 1769904000;
const BEGINN_BEIM_ANLEGEN = 1;
const ENDE_BEIM_ANLEGEN = 2;
const RECHNUNG_CENT = 1900;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const NEU = "sub_rueckkehr_neu";
const DIREKT = "sub_rueckkehr_direkt";
const KARTE = "pm_karte_1";
const ALTE_KARTE = "pm_schon_gebunden";
const NUMMER_EINGEREIHT = { ok: true, wert: { reason: "queued" } };

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgTestStore;

before(async () => {
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgTestStore }] =
    await importNachUmgebung(
      { VOICE_TARIFF_DEFAULT_CENTS: "6" },
      () => import("../../src/config.ts"),
      () => import("../../src/wiring/web-login.js"),
      () => import("../../src/app.js"),
      () => import("../../src/web-auth.js"),
      () => import("../pg-helpers.js"),
    );
  Object.assign(config.billing, {
    paymentEnabled: true,
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL,
    stripeApiBase: STRIPE_BASIS,
    stripeStarterPriceId: STARTER_PREIS,
    stripeBusinessPriceId: BUSINESS_PREIS,
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  config.auth.sessionSecret = WEB_SITZUNGS_GEHEIMNIS;
});

function abo({ id = NEU, status = "active", preis = STARTER_PREIS, zahlungsart = null, beginn = PERIODENBEGINN, ende = PERIODENENDE }) {
  return {
    id,
    object: "subscription",
    customer: STRIPE_KUNDE,
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: zahlungsart,
    latest_invoice: { total: RECHNUNG_CENT },
    items: {
      object: "list",
      data: [{ id: `si_${id}`, price: { id: preis }, current_period_start: beginn, current_period_end: ende }],
    },
  };
}

const karte = (id = KARTE) => ({ id, object: "payment_method", type: "card" });
const stripeFehler = () => Response.json({ error: { message: "Stripe kaputt" } }, { status: HTTP_SERVER_ERROR });
const fristAbgelaufen = () => Promise.reject(new DOMException("Die Frist ist abgelaufen", "TimeoutError"));

function stripeAttrappe({ abos = [], liste = null }) {
  const anfragen = [];
  function abosAntwort(adresse) {
    const kundeStimmt = adresse.searchParams.get("customer") === STRIPE_KUNDE;
    const alle = adresse.searchParams.get("status") === "all";
    if (!kundeStimmt || !alle) return Response.json({ error: { message: "erwartet customer und status=all" } }, { status: HTTP_BAD_REQUEST });
    if (liste) return liste();
    return Response.json({ object: "list", data: abos, has_more: false });
  }
  const angelegt = () =>
    Response.json(abo({ id: DIREKT, beginn: BEGINN_BEIM_ANLEGEN, ende: ENDE_BEIM_ANLEGEN }));
  const WEGE = [
    { methode: "GET", passt: (pfad) => pfad === ABO_LISTE, antwort: abosAntwort },
    { methode: "POST", passt: (pfad) => pfad === ABO_LISTE, antwort: angelegt },
    { methode: "GET", passt: (pfad) => pfad.startsWith(ZAHLUNGSARTEN), antwort: stripeFehler },
  ];
  async function fetchAttrappe(ziel, init = {}) {
    const adresse = new URL(String(ziel));
    if (adresse.origin !== STRIPE_BASIS) throw new Error(`Testaufbau: unerwartete Anfrage an ${adresse.origin}`);
    const methode = init.method ?? "GET";
    anfragen.push({ methode, pfad: adresse.pathname });
    const weg = WEGE.find((kandidat) => kandidat.methode === methode && kandidat.passt(adresse.pathname));
    if (weg) return weg.antwort(adresse);
    return Response.json({ error: { message: `unerwartet ${methode} ${adresse.pathname}` } }, { status: HTTP_NOT_FOUND });
  }
  return { anfragen, fetchAttrappe };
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

function aboAbschliessen(basis, cookie, plan) {
  const rumpf = JSON.stringify({ plan });
  return senden(basis, {
    methode: "POST",
    pfad: ABO_PFAD,
    kopf: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(rumpf), Cookie: cookie },
    rumpf,
  });
}

const zurueckkehren = (basis, cookie, plan) =>
  senden(basis, { methode: "GET", pfad: `${RUECKKEHR_PFAD}?session_id=${BEZAHLSEITE}&plan=${plan}`, kopf: { Cookie: cookie } });

async function kundeAnlegen(store, runner, { status, zahlungsart, kopie }) {
  store.load().tenants.push({
    id: MANDANT,
    status: "suspended",
    firstName: "Kunde",
    ownerName: "Kunde Rueckkehr",
    idpSubject: KUNDE_SUB,
  });
  store.setTenantStripe(MANDANT, { customerId: STRIPE_KUNDE, paymentMethodId: zahlungsart });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: KUNDE_SUB, email: KUNDE_MAIL });
  if (tenantId !== MANDANT) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${MANDANT}`);
  if (status !== "suspended") await accounts.setStatus(MANDANT, status);
  if (kopie) store.setTenantSubscription(MANDANT, kopie);
  const sitzung = await webAuth.makeSessions(runner).create({ sub: KUNDE_SUB, tenantId: MANDANT, ttlSeconds: SITZUNG_DAUER_S });
  return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(sitzung.id, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function hermesStarten({ store, runner }) {
  const app = express();
  installGlobalMiddleware({ app, config });
  await wireWebLogin({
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

async function mitHermes({ stripe = {}, status = "suspended", zahlungsart = null, kopie = null }, ablauf) {
  const attrappe = stripeAttrappe(stripe);
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = attrappe.fetchAttrappe;
  try {
    const { store, runner } = await makePgTestStore();
    const cookie = await kundeAnlegen(store, runner, { status, zahlungsart, kopie });
    const { basis, schliessen } = await hermesStarten({ store, runner });
    try {
      return await ablauf({
        store,
        runner,
        anfragen: attrappe.anfragen,
        kehreZurueck: (plan = "starter") => zurueckkehren(basis, cookie, plan),
        abonniere: (plan) => aboAbschliessen(basis, cookie, plan),
      });
    } finally {
      await schliessen();
    }
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

async function mandantenstatus(h) {
  return h.runner.withClient(async (client) => {
    const { rows } = await client.query("SELECT status FROM tenant WHERE id = $1", [MANDANT]);
    return rows[0].status;
  });
}

async function stand(h) {
  return {
    kopie: h.store.tenantSubscription(MANDANT),
    zahlungsart: h.store.tenantStripe(MANDANT),
    status: await mandantenstatus(h),
  };
}

function istAktivWieBeiStripe(kopie, kennung = NEU) {
  assert.equal(kopie.zustand, "aktiv", "Kopie hat den Zustand aktiv");
  assert.equal(kopie.subscriptionId, kennung);
  assert.equal(kopie.planSlug, "starter");
  assert.equal(kopie.currentPeriodStart, PERIODENBEGINN);
  assert.equal(kopie.currentPeriodEnd, PERIODENENDE);
  assert.equal(kopie.endetAm ?? null, null, "endet am ist leer");
}

test("Kriterium 10: Rückkehr ohne jede Stripe-Meldung, Stripe liefert active, die Kopie kommt aus dem Abo und die Weiterleitung geht auf Erfolg", async () => {
  await mitHermes({ stripe: { abos: [abo({})] } }, async (h) => {
    const antwort = await h.kehreZurueck();
    assert.equal(antwort.status, HTTP_FOUND);
    assert.equal(antwort.kopf.location, ERFOLG, "die Rückkehr leitet auf den Erfolgsweg");
    istAktivWieBeiStripe(h.store.tenantSubscription(MANDANT));
    assert.equal(await mandantenstatus(h), "active");
    assert.ok(
      h.anfragen.some(({ methode, pfad }) => methode === "GET" && pfad === ABO_LISTE),
      "Hermes liest die Abo-Liste des Kunden bei Stripe",
    );
  });
});

for (const [fall, liste] of [
  ["Status 500", stripeFehler],
  ["keiner Antwort innerhalb der Frist", fristAbgelaufen],
]) {
  test(`Kriterium 10: antwortet Stripe mit ${fall}, bleibt alles feldgleich und die Weiterleitung geht auf den Fehlschlag-Weg`, async () => {
    await mitHermes({ stripe: { liste } }, async (h) => {
      const vorher = await stand(h);
      const antwort = await h.kehreZurueck();
      assert.equal(antwort.status, HTTP_FOUND);
      assert.equal(antwort.kopf.location, FEHLSCHLAG, "die Rückkehr leitet auf den Fehlschlag-Weg");
      assert.deepEqual(await stand(h), vorher);
    });
  });
}

test("Kriterium 10: ein Tarif im Parameter plan, der nicht zum Abo bei Stripe passt, ändert nichts, es gilt der Tarif von Stripe", async () => {
  await mitHermes({ stripe: { abos: [abo({})] } }, async (h) => {
    const antwort = await h.kehreZurueck("business");
    assert.equal(antwort.kopf.location, ERFOLG, "die Rückkehr leitet auf den Erfolgsweg");
    istAktivWieBeiStripe(h.store.tenantSubscription(MANDANT));
  });
});

test("Kriterium 10: liefert Stripe keine Abos (weiß nicht), bleibt alles feldgleich und die Weiterleitung geht auf den Fehlschlag-Weg", async () => {
  await mitHermes({ stripe: { abos: [] } }, async (h) => {
    const vorher = await stand(h);
    const antwort = await h.kehreZurueck();
    assert.equal(antwort.kopf.location, FEHLSCHLAG, "ohne Abo bei Stripe leitet die Rückkehr auf den Fehlschlag-Weg");
    assert.deepEqual(await stand(h), vorher);
  });
});

test("Szenario: die Rückkehr nach einer schon abgeglichenen Rückkehr ändert die Kopie nicht mehr und leitet auf Erfolg", async () => {
  await mitHermes({ stripe: { abos: [abo({ zahlungsart: karte() })] } }, async (h) => {
    assert.equal((await h.kehreZurueck()).kopf.location, ERFOLG, "die erste Rückkehr leitet auf den Erfolgsweg");
    const nachErster = await stand(h);
    assert.equal((await h.kehreZurueck()).kopf.location, ERFOLG, "die zweite Rückkehr leitet auf den Erfolgsweg");
    assert.deepEqual(await stand(h), nachErster);
  });
});

test("Kriterium 15: die Rückkehr bindet die Zahlungsart aus dem Abo, ein anschließendes Direkt-Abo scheitert nicht an no_card", async () => {
  await mitHermes({ stripe: { abos: [abo({ zahlungsart: karte() })] } }, async (h) => {
    assert.equal((await h.kehreZurueck()).kopf.location, ERFOLG, "die Rückkehr leitet auf den Erfolgsweg");
    const { paymentMethodId, paymentMethodType } = h.store.tenantStripe(MANDANT);
    assert.equal(paymentMethodId, KARTE, `${KARTE} ist nach der Rückkehr am Mandanten gebunden`);
    assert.equal(paymentMethodType, "card");
    const antwort = await h.abonniere("starter");
    assert.notEqual(antwort.koerper?.error, "no_card", "das Direkt-Abo scheitert nicht an der fehlenden Karte");
  });
});

test("Kriterium 15: bei zahlung_offen bindet die Rückkehr die Zahlungsart und leitet auf den Fehlschlag-Weg", async () => {
  await mitHermes({ stripe: { abos: [abo({ status: "past_due", zahlungsart: karte() })] } }, async (h) => {
    const antwort = await h.kehreZurueck();
    assert.equal(antwort.kopf.location, FEHLSCHLAG, "nur aktiv leitet auf den Erfolgsweg");
    assert.equal(h.store.tenantSubscription(MANDANT).zustand, "zahlung_offen");
    assert.equal(h.store.tenantStripe(MANDANT).paymentMethodId, KARTE, `${KARTE} ist am Mandanten gebunden`);
  });
});

test("Kriterium 15: eine schon gebundene Zahlungsart bleibt bei der Rückkehr, auch wenn Stripe eine andere liefert", async () => {
  await mitHermes({ stripe: { abos: [abo({ zahlungsart: karte() })] }, zahlungsart: ALTE_KARTE }, async (h) => {
    const vorher = h.store.tenantStripe(MANDANT);
    assert.equal((await h.kehreZurueck()).kopf.location, ERFOLG, "die Rückkehr leitet auf den Erfolgsweg");
    assert.equal(h.store.tenantSubscription(MANDANT).zustand, "aktiv", "Kopie hat den Zustand aktiv");
    assert.deepEqual(h.store.tenantStripe(MANDANT), vorher, "die gebundene Zahlungsart bleibt");
  });
});

test("Kriterium 11: das Direkt-Abo legt das Abo bei Stripe an, die Kopie entsteht aus dem Abgleich", async () => {
  await mitHermes({ stripe: { abos: [abo({ id: DIREKT })] }, zahlungsart: ALTE_KARTE }, async (h) => {
    const antwort = await h.abonniere("starter");
    assert.equal(antwort.status, HTTP_OK);
    assert.equal(h.anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad === ABO_LISTE).length, 1, "genau ein Abo bei Stripe angelegt");
    istAktivWieBeiStripe(h.store.tenantSubscription(MANDANT), DIREKT);
  });
});

test("Kriterium 11: scheitert der Abgleich nach dem Direkt-Abo bei Stripe, bleibt die Kopie feldgleich und ohne Zustand aktiv", async () => {
  await mitHermes({ stripe: { liste: stripeFehler }, zahlungsart: ALTE_KARTE }, async (h) => {
    const vorher = h.store.tenantSubscription(MANDANT);
    await h.abonniere("starter");
    assert.equal(h.anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad === ABO_LISTE).length, 1, "das Abo wurde bei Stripe angelegt");
    const nachher = h.store.tenantSubscription(MANDANT);
    assert.notEqual(nachher.zustand, "aktiv");
    assert.deepEqual(nachher, vorher, "nur der Abgleich schreibt die Kopie, nicht das Anlegen");
  });
});
