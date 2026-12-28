import assert from "node:assert/strict";

import express from "express";

import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { signiertSenden } from "../helpers/stripe-meldung-senden.js";
import { ZUGANGS_KOPF } from "../last/ersatz-starten.js";
import {
  BREVO_ABO_MESSUNG_SCHLUESSEL,
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  WEB_SITZUNGS_GEHEIMNIS,
} from "./erfundene-geheimnisse.js";
import { einrichtungPfad, starteNachbau } from "./nachbau.js";
import { PRO, STARTER, kennungenVon } from "./stripe-bestand.js";
import request from "./testserver-anfrage.mjs";
import { importNachUmgebung } from "./umgebung-import.js";

const LOKAL = "127.0.0.1";
const SITZUNG_DAUER_S = 3600;
const WEBHOOK_PFAD = "/webhooks/stripe";
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });
const NUMMER_IN_ARBEIT = async () => ({ ok: true, wert: { reason: "queued" } });

const umgebung = (nachbau) => ({
  ...nachbau.umgebungFuerHermes,
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  PUBLIC_URL: "https://abo-kunde.test",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  OIDC_CLIENT_ID: "client_abo_kunde",
  OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  STRIPE_PUBLISHABLE_KEY: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  STRIPE_WEBHOOK_SECRET: ERSATZ_STRIPE_TESTGEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: STARTER.id,
  STRIPE_BUSINESS_PRICE_ID: PRO.id,
  MINUTEN_STARTER: "30",
  MINUTEN_PRO: "120",
  BREVO_API_KEY: BREVO_ABO_MESSUNG_SCHLUESSEL,
  MAIL_FROM: "absender@abo-kunde.invalid",
  STRIPE_NUMBER_SETUP_PRICE_ID: "price_einrichtung_nachbau",
});

async function starteHermes(t, { config, wireWebLogin, store, runner, protokoll, provision = NUMMER_IN_ARBEIT }) {
  const app = express();
  const laeufe = new Map();
  app.use(express.json({ verify: (req, _res, rohtext) => Object.assign(req, { rawBody: rohtext }) }));
  const { zeitplaeneAnmelden } = await wireWebLogin({
    app,
    config,
    store,
    audit: (aktion, _req, angaben) => protokoll.push(`${aktion} ${angaben ?? ""}`),
    provision,
    sendeAlarm: () => {},
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => void laeufe.set(name, lauf) },
  });
  await zeitplaeneAnmelden();
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((fertig) => server.close(fertig)));
  return { adresse: `http://${LOKAL}:${server.address().port}`, versendeKundenmails: () => laeufe.get("kundenmail")() };
}

export async function starteHermesMitNachbau(t) {
  const nachbau = await starteNachbau(t);
  const [{ config }, { wireWebLogin }, webAuth, { legeMandantAn, makePgTestStore }] = await importNachUmgebung(
    umgebung(nachbau),
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../../src/kundenkonto/web-auth.js"),
    () => import("../pg-helpers.js"),
  );
  const { store, runner } = await makePgTestStore();
  const protokoll = [];
  const starte = (abrechnung = {}, provision) => starteHermes(t, { config: { ...config, billing: { ...config.billing, ...abrechnung } }, wireWebLogin, store, runner, protokoll, provision });
  const { adresse, versendeKundenmails } = await starte();
  let meldungen = 0;

  const frage = async (methode, pfad, { cookie, body, bei = adresse } = {}) => {
    const antwort = await request(methode, `${bei}${pfad}`, { cookie, body });
    return { status: antwort.status, body: JSON.parse(antwort.body) };
  };
  const alsAngemeldet = (cookie) => ({
    hole: (pfad, bei) => frage("GET", pfad, { cookie, bei }),
    sende: (pfad, { body = {}, bei } = {}) => frage("POST", pfad, { cookie, body, bei }),
  });

  const liesBeiStripe = async (pfad) => {
    const antwort = await nachbau.hole(pfad, { headers: ZUGANGS_KOPF });
    const text = await antwort.text();
    assert.equal(antwort.status, 200, `bei Stripe ist GET ${pfad} lesbar, bekam: ${text}`);
    return JSON.parse(text);
  };

  const mailadresseVon = (name) => `${name}@abo-kunde.invalid`;

  const meldeAn = async (name, { kontoStatus, beiStripe, kopie }) => {
    const [sub, tenant] = [`sub-${name}`, `t_sub-${name}`];
    await legeMandantAn(store, tenant, { idpSubject: sub });
    if (beiStripe) await store.setTenantStripe(tenant, { customerId: kennungenVon(name).kunde });
    if (kopie) await store.setTenantSubscription(tenant, kopie);
    const konten = webAuth.makeAccounts(runner);
    await konten.upsertOnFirstLogin({ sub, email: mailadresseVon(name) });
    await konten.setStatus(tenant, kontoStatus);
    const { id } = await webAuth.makeSessions(runner).create({ sub, tenantId: tenant, ttlSeconds: SITZUNG_DAUER_S });
    return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(id, WEB_SITZUNGS_GEHEIMNIS))}`;
  };

  return {
    nachbau,
    protokoll,
    holeOhneAnmeldung: (pfad) => frage("GET", pfad),
    weiteresHermes: async (abrechnung, provision) => (await starte(abrechnung, provision)).adresse,
    async angemeldeterKunde(name, bestand, kopie) {
      await nachbau.legeStripeBestandAn(bestand);
      const cookie = await meldeAn(name, { kontoStatus: "active", beiStripe: true, kopie });
      return alsAngemeldet(cookie);
    },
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
      const { payments } = await liesBeiStripe(`/v1/invoices/${rechnung}?expand[]=payments.data.payment.payment_intent`);
      const [{ payment }] = payments.data;
      return payment.payment_intent;
    },
    einrichtungZu: (clientSecret) => liesBeiStripe(einrichtungPfad(clientSecret)),
    async meldeAboAenderung(name) {
      const { kunde, abo } = kennungenVon(name);
      const { data: abos } = await liesBeiStripe(`/v1/subscriptions?customer=${kunde}&status=all`);
      meldungen += 1;
      const ereignis = { id: `evt_${name}_${meldungen}`, type: "customer.subscription.updated", created: Math.floor(jetztMs() / 1000), data: { object: abos.find(({ id }) => id === abo) } };
      return signiertSenden({ basis: adresse, pfad: WEBHOOK_PFAD, geheimnis: ERSATZ_STRIPE_TESTGEHEIMNIS, jetztMs: jetztMs() }, ereignis);
    },
    async mailsAn(name) {
      await versendeKundenmails();
      const mails = (await nachbau.anfragen(MAILVERSAND)).map(({ inhalt }) => JSON.parse(inhalt));
      return mails.filter(({ to }) => to.some(({ email }) => email === mailadresseVon(name))).map(({ subject, textContent }) => ({ betreff: subject, text: textContent }));
    },
  };
}
