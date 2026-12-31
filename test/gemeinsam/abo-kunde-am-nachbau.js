import assert from "node:assert/strict";

import express from "express";

import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { signiertSenden } from "../helpers/stripe-meldung-senden.js";
import { ZUGANGS_KOPF } from "../last/ersatz-starten.js";
import {
  BREVO_ABO_MESSUNG_SCHLUESSEL,
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_VERWALTUNG_SCHLUESSEL,
} from "./erfundene-geheimnisse.js";
import { einrichtungPfad, starteNachbau } from "./nachbau.js";
import { stripeKundenWarteschlange } from "./stripe-kunden-warteschlange.js";
import { PAKET_PREISE, PLUS, PRO, STARTER, kennungenVon } from "./stripe-bestand.js";
import request from "./testserver-anfrage.mjs";
import { importNachUmgebung } from "./umgebung-import.js";

const LOKAL = "127.0.0.1";
const SITZUNG_DAUER_S = 3600;
const WEBHOOK_PFAD = "/webhooks/stripe";
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });
export const NUMMER_BESTELLT = Object.freeze({ ok: true, wert: { reason: "queued" } });
const NUMMER_IN_ARBEIT = async () => NUMMER_BESTELLT;
export const mandantVon = (name) => `t_sub-${name}`;
export const OEFFENTLICHE_ADRESSE = "https://abo-kunde.test";
export const EINRICHTUNG_PREIS = "price_einrichtung_nachbau";
export const mailadresseVon = (name) => `${name}@abo-kunde.invalid`;

const umgebung = (nachbau) => ({
  ...nachbau.umgebungFuerHermes,
  MULTI_TENANT: "true",
  RATE_LIMIT_PER_MIN: "1000",
  SELF_SERVICE_ENABLED: "true",
  PUBLIC_URL: OEFFENTLICHE_ADRESSE,
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  OIDC_CLIENT_ID: "client_abo_kunde",
  OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  WORKOS_MANAGEMENT_API_KEY: WORKOS_VERWALTUNG_SCHLUESSEL,
  PROVISIONING_COUNTRY: "DE",
  BETTERSTACK_ALERT_URL: "",
  STRIPE_PUBLISHABLE_KEY: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  STRIPE_WEBHOOK_SECRET: ERSATZ_STRIPE_TESTGEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: STARTER.id,
  STRIPE_PLUS_PRICE_ID: PLUS.id,
  STRIPE_BUSINESS_PRICE_ID: PRO.id,
  STRIPE_MINUTES_SMALL_PRICE_ID: PAKET_PREISE.klein.id,
  STRIPE_MINUTES_MEDIUM_PRICE_ID: PAKET_PREISE.mittel.id,
  STRIPE_MINUTES_LARGE_PRICE_ID: PAKET_PREISE.gross.id,
  MINUTEN_STARTER: "30",
  MINUTEN_PLUS: "60",
  MINUTEN_PRO: "120",
  BREVO_API_KEY: BREVO_ABO_MESSUNG_SCHLUESSEL,
  MAIL_FROM: "absender@abo-kunde.invalid",
  STRIPE_NUMBER_SETUP_PRICE_ID: EINRICHTUNG_PREIS,
});

const angemeldetUeber = (frage) => (cookie) => ({
  cookie,
  hole: (pfad, bei) => frage("GET", pfad, { cookie, bei }),
  sende: (pfad, { body = {}, bei } = {}) => frage("POST", pfad, { cookie, body, bei }),
});

const mitEinstellungen = (config, { abrechnung, anmeldung, mail, server }) => ({
  ...config,
  mail: { ...config.mail, ...mail },
  auth: { ...config.auth, ...anmeldung },
  billing: { ...config.billing, ...abrechnung },
  server: { ...config.server, ...server },
});

function minutenlaufVon({ laeufe, warteschlange, verarbeiteStripeKunde }) {
  return {
    async reiheOffeneKundenEin() {
      const lauf = laeufe.get("stripe-offen");
      assert.ok(lauf, `Hermes hat keinen Zeitplan „stripe-offen“, der offene Kunden nachholt. Bekannt sind: ${[...laeufe.keys()].join(", ")}`);
      await lauf();
      await offeneArbeitAbwarten();
    },
    warteschlangeNimmtAn: warteschlange.setzeAnnahme,
    async arbeiteEingereihteAb() {
      assert.equal(typeof verarbeiteStripeKunde, "function", "wireWebLogin gibt verarbeiteStripeKunde(kunde) zurück");
      await warteschlange.arbeiteAb(verarbeiteStripeKunde);
      await offeneArbeitAbwarten();
    },
  };
}

async function starteHermes(t, { config, wireWebLogin, makeMemoryQueue, sendeAlarm, sendeVorfall, store, runner, protokoll, provision = NUMMER_IN_ARBEIT }) {
  const app = express();
  const laeufe = new Map();
  const warteschlange = stripeKundenWarteschlange(makeMemoryQueue);
  app.set("trust proxy", 1);
  app.use(express.json({ verify: (req, _res, rohtext) => Object.assign(req, { rawBody: rohtext }) }));
  const { zeitplaeneAnmelden, verarbeiteStripeKunde } = await wireWebLogin({
    app,
    config,
    store,
    audit: (aktion, _req, angaben) => protokoll.push(`${aktion} ${angaben ?? ""}`),
    provision,
    sendeAlarm,
    sendeVorfall,
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => void laeufe.set(name, lauf) },
    reiheStripeKundeEin: warteschlange.reiheStripeKundeEin,
  });
  await zeitplaeneAnmelden();
  await offeneArbeitAbwarten();
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((fertig) => server.close(fertig)));
  return {
    adresse: `http://${LOKAL}:${server.address().port}`,
    versendeKundenmails: () => laeufe.get("kundenmail")(),
    stuendlicherAbgleich: () => laeufe.get("abgleich")(),
    ...minutenlaufVon({ laeufe, warteschlange, verarbeiteStripeKunde }),
  };
}

const mailsMitHtmlNach = (nachbau, versendeKundenmails) => async (name) => {
  await versendeKundenmails();
  const mails = (await nachbau.anfragen(MAILVERSAND)).map(({ inhalt }) => JSON.parse(inhalt));
  return mails.filter(({ to }) => to.some(({ email }) => email === mailadresseVon(name))).map(({ subject, textContent, htmlContent }) => ({ betreff: subject, text: textContent, html: htmlContent }));
};

const mailsNach = (nachbau, versendeKundenmails) => async (name) =>
  (await mailsMitHtmlNach(nachbau, versendeKundenmails)(name)).map(({ betreff, text }) => ({ betreff, text }));

const landAus = (db) => async (mandant) => {
  const { rows } = await db.query("SELECT country, timezone FROM tenant WHERE id = $1", [mandant]);
  return { ...rows[0] };
};

function zustellungAn(adresse, laufende) {
  const stelleNurZu = (ereignis, { bei = adresse, geheimnis = ERSATZ_STRIPE_TESTGEHEIMNIS, verspaetungMs = 0 } = {}) =>
    signiertSenden({ basis: bei, pfad: WEBHOOK_PFAD, geheimnis, jetztMs: jetztMs() - verspaetungMs }, ereignis);
  const stelleZu = async (ereignis, zustellung = {}) => {
    const antwort = await stelleNurZu(ereignis, zustellung);
    await laufende.get(zustellung.bei ?? adresse).arbeiteEingereihteAb();
    return antwort;
  };
  return { stelleNurZu, stelleZu };
}

async function ausDatenbank(bisher, neu) {
  await bisher.schreibvorgaengeAbwarten();
  await neu.init();
  return neu;
}

const ladeHermes = (nachbau) =>
  importNachUmgebung(
    umgebung(nachbau),
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../../src/kundenkonto/web-auth.js"),
    () => import("../pg-helpers.js"),
    () => import("../../src/anrufe/eingang.ts"),
    () => import("../helpers/nummern-in-datenbank.js"),
    () => import("../../src/store/eingang.js"),
    () => import("../../src/nummern/eingang.ts"),
  );

export async function starteHermesMitNachbau(t, { provision: ersteProvision, abrechnung, sendeAlarm: eigenerAlarm } = {}) {
  const nachbau = await starteNachbau(t);
  const [{ config }, { wireWebLogin }, webAuth, { legeAnrufeAn, legeMandantAn, makePgStoreMitSperre, makePgTestStore }, { sendBootstrapAlertSms: sendeAlarm, sendeVorfall }, { nummerEinfuegen }, { macheTagessummen }, { makeMemoryQueue }] = await ladeHermes(nachbau);
  const { store, runner, db } = await makePgTestStore({ mitHalt: true });
  const protokoll = [];
  const laufende = new Map();
  const starte = async (einstellungen = {}, provision, speicher = store) => {
    const server = await starteHermes(t, { config: mitEinstellungen(config, einstellungen), wireWebLogin, makeMemoryQueue, sendeAlarm: eigenerAlarm ?? sendeAlarm, sendeVorfall, store: speicher, runner, protokoll, provision });
    laufende.set(server.adresse, server);
    return server;
  };
  const { adresse, ...hauptserver } = await starte({ abrechnung }, ersteProvision);
  let meldungen = 0;

  const frage = async (methode, pfad, { cookie, body, bei = adresse } = {}) => {
    const antwort = await request(methode, `${bei}${pfad}`, { cookie, body });
    return { status: antwort.status, body: JSON.parse(antwort.body) };
  };
  const alsAngemeldet = angemeldetUeber(frage);

  const liesBeiStripe = async (pfad) => {
    const antwort = await nachbau.hole(pfad, { headers: ZUGANGS_KOPF });
    const text = await antwort.text();
    assert.equal(antwort.status, 200, `bei Stripe ist GET ${pfad} lesbar, bekam: ${text}`);
    return JSON.parse(text);
  };

  const neueSitzung = async (name) => {
    const { id } = await webAuth.makeSessions(runner).create({ sub: `sub-${name}`, tenantId: mandantVon(name), ttlSeconds: SITZUNG_DAUER_S });
    return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(id, WEB_SITZUNGS_GEHEIMNIS))}`;
  };

  const meldeAn = async (name, { kontoStatus, beiStripe, kopie }) => {
    const [sub, tenant] = [`sub-${name}`, mandantVon(name)];
    await legeMandantAn(store, tenant, { idpSubject: sub });
    if (beiStripe) await store.setTenantStripe(tenant, { customerId: kennungenVon(name).kunde });
    if (kopie) await store.setTenantSubscription(tenant, kopie);
    const konten = webAuth.makeAccounts(runner);
    await konten.upsertOnFirstLogin({ sub, email: mailadresseVon(name) });
    await konten.setStatus(tenant, kontoStatus);
    return neueSitzung(name);
  };

  const legeKundenAn = async (name, { bestand, kopie, kontoStatus }) => {
    await nachbau.legeStripeBestandAn(bestand);
    return alsAngemeldet(await meldeAn(name, { kontoStatus, beiStripe: true, kopie }));
  };

  const stripeEreignis = (type, objekt) => {
    meldungen += 1;
    return { id: `evt_abo_kunde_${meldungen}`, type, created: Math.floor(jetztMs() / 1000), data: { object: objekt } };
  };
  const { stelleNurZu, stelleZu } = zustellungAn(adresse, laufende);

  return {
    adresse,
    nachbau,
    protokoll,
    ...hauptserver,
    vermerkeMeldung: (kunde) => store.stripeAbgleich.melde(kunde),
    liesBeiStripe,
    holeOhneAnmeldung: (pfad) => frage("GET", pfad),
    weiteresHermes: async (abrechnung, provision) => (await starte({ abrechnung }, provision)).adresse,
    startetHermes: (provision, abrechnung) => starte({ abrechnung }, provision),
    hermesMitAnmeldung: async (anmeldung) => (await starte({ anmeldung }, ersteProvision)).adresse,
    hermesMitMailversand: (mail) => starte({ mail }),
    hermesOhneOeffentlicheAdresse: async () => (await starte({ server: { publicUrl: "" } })).adresse,
    sql: (text, werte) => db.query(text, werte),
    tagessummen: macheTagessummen(runner),
    legeNummerAn: (nummer) => nummerEinfuegen(db, nummer),
    legeAnrufAn: (anruf) => legeAnrufeAn(db, [anruf]),
    angemeldeterKunde: (name, bestand, kopie) => legeKundenAn(name, { bestand, kopie, kontoStatus: "active" }),
    gesperrterKunde: (name, bestand, kopie) => legeKundenAn(name, { bestand, kopie, kontoStatus: "suspended" }),
    meldetSichNeuAn: async (name) => alsAngemeldet(await neueSitzung(name)),
    stripeEreignis,
    stelleZu,
    stelleNurZu,
    landVon: landAus(db),
    async angemeldeterBesucher(name) {
      const cookie = await meldeAn(name, { kontoStatus: "suspended", beiStripe: false });
      return alsAngemeldet(cookie);
    },
    async beiStripe(name) {
      const { kunde } = kennungenVon(name);
      const { data: abos } = await liesBeiStripe(`/v1/subscriptions?customer=${kunde}&status=all&expand[]=data.customer&expand[]=data.schedule`);
      const { data: rechnungen } = await liesBeiStripe(`/v1/invoices?customer=${kunde}`);
      return { abos, rechnungen };
    },
    async zahlungZu(rechnung) {
      const { payments: { data: [{ payment }] } } = await liesBeiStripe(`/v1/invoices/${rechnung}?expand[]=payments.data.payment.payment_intent`);
      return payment.payment_intent;
    },
    einrichtungZu: (clientSecret) => liesBeiStripe(einrichtungPfad(clientSecret)),
    async meldeAboAenderung(name) {
      const { kunde, abo } = kennungenVon(name);
      const { data: abos } = await liesBeiStripe(`/v1/subscriptions?customer=${kunde}&status=all`);
      return stelleZu(stripeEreignis("customer.subscription.updated", abos.find(({ id }) => id === abo)));
    },
    mailsAn: mailsNach(nachbau, hauptserver.versendeKundenmails),
    mailsMitHtmlAn: mailsMitHtmlNach(nachbau, hauptserver.versendeKundenmails),
    lehneNaechsteMailAb: (name) => nachbau.bestelle({ ...MAILVERSAND, status: 500, enthaelt: mailadresseVon(name) }),
    async startetNeu() {
      const neu = await starte({}, ersteProvision, await ausDatenbank(store, makePgStoreMitSperre(runner)));
      return { mailsAn: mailsNach(nachbau, neu.versendeKundenmails) };
    },
  };
}
