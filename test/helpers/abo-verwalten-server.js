import assert from "node:assert/strict";

import express from "express";

import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import {
  BREVO_ABO_MESSUNG_SCHLUESSEL,
  STRIPE_GRUNDUMGEBUNG_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
} from "../gemeinsam/erfundene-geheimnisse.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { makeStripeStub } from "../helpers.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { signiertSenden } from "./stripe-meldung-senden.js";

export const KUNDE = Object.freeze({ sub: "sub-abo-verwalten", tenant: "t_sub-abo-verwalten", mail: "kunde@abo-verwalten.invalid", stripe: "cus_abo_verwalten", abo: "sub_abo_verwalten" });
export const MINUTEN = Object.freeze({ starter: 30, business: 120 });
export const ZWEITER_KUNDE = Object.freeze({ sub: "sub-abo-zweiter", tenant: "t_sub-abo-zweiter", mail: "zweiter@abo-verwalten.invalid", stripe: "cus_abo_zweiter", abo: "sub_abo_zweiter" });
export const PREIS_KENNUNG = Object.freeze({ starter: "price_starter_verwalten", business: "price_pro_verwalten" });

const LOKAL = "127.0.0.1";
const WEBHOOK_PFAD = "/webhooks/stripe";
const BREVO_BASIS = "https://api.brevo.com";
const HTTP_CREATED = 201;
const SITZUNG_DAUER_S = 3600;
const BASIS = webLoginBasisKonfiguration("https://api.workos.test");
const NUMMER_IN_ARBEIT = async () => ({ ok: true, wert: { reason: "queued" } });
const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

function konfiguration({ preise, veroeffentlichbarerSchluessel }) {
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...BASIS.auth, workosManagementApiKey: "" },
    server: { ...config.server, publicUrl: "https://abo-verwalten.test", webDistDir: "" },
    billing: {
      ...config.billing,
      paymentEnabled: true,
      stripePublishableKey: veroeffentlichbarerSchluessel,
      stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
      stripeStarterPriceId: preise.starter,
      stripeBusinessPriceId: preise.business,
      stripeNumberSetupPriceId: "price_einrichtung_verwalten",
      minutenJeTarif: MINUTEN,
    },
    safety: { ...config.safety, ...BASIS.safety },
    mail: { ...config.mail, smtpHost: "", brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL, mailFrom: "absender@abo-verwalten.invalid" },
  };
}

async function anmelden(runner, { kunde, kontoStatus }) {
  const accounts = makeAccounts(runner);
  await accounts.upsertOnFirstLogin({ sub: kunde.sub, email: kunde.mail });
  await accounts.setStatus(kunde.tenant, kontoStatus);
  const { id } = await makeSessions(runner).create({ sub: kunde.sub, tenantId: kunde.tenant, ttlSeconds: SITZUNG_DAUER_S });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, BASIS.auth.sessionSecret))}`;
}

async function anlegen(store, { kunde, kundeBeiStripe, kopie }) {
  await legeMandantAn(store, kunde.tenant, { idpSubject: kunde.sub });
  if (kundeBeiStripe) await store.setTenantStripe(kunde.tenant, { customerId: kunde.stripe });
  await store.setTenantSubscription(kunde.tenant, kopie);
}

async function starten({ kunden, provision, protokoll, ...einstellungen }) {
  const { store, runner } = await makePgTestStore();
  for (const angaben of kunden) await anlegen(store, angaben);
  const app = express();
  app.use(express.json({ verify: (req, _res, rohtext) => Object.assign(req, { rawBody: rohtext }) }));
  const laeufe = new Map();
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(einstellungen),
    store,
    audit: (aktion, _req, angaben) => protokoll.push(`${aktion} ${angaben ?? ""}`),
    provision,
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => void laeufe.set(name, lauf) },
  });
  const cookies = new Map();
  for (const angaben of kunden) cookies.set(angaben.kunde, await anmelden(runner, angaben));
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  let angemeldet = null;
  const kundenmailLauf = async () => {
    angemeldet ??= zeitplaeneAnmelden();
    await angemeldet;
    await laeufe.get("kundenmail")();
  };
  return { cookies, server, kundenmailLauf, basis: `http://${LOKAL}:${server.address().port}` };
}

function mitMailversand(stripeAntwort, mails) {
  return async (adresse, optionen = {}) => {
    if (new URL(String(adresse)).origin !== BREVO_BASIS) return stripeAntwort(adresse, optionen);
    const { to, subject, textContent } = JSON.parse(optionen.body);
    mails.push({ an: to.map(({ email }) => email), betreff: subject, text: textContent });
    return Response.json({}, { status: HTTP_CREATED });
  };
}

export async function mitAngemeldetemKunden(
  {
    stripe,
    kundeBeiStripe = true,
    kontoStatus = "active",
    kopie,
    zweiteKopie,
    provision = NUMMER_IN_ARBEIT,
    preise = PREIS_KENNUNG,
    veroeffentlichbarerSchluessel = STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  },
  lauf,
) {
  const [mails, protokoll] = [[], []];
  const kunden = [{ kunde: KUNDE, kundeBeiStripe, kontoStatus, kopie }];
  if (zweiteKopie) kunden.push({ kunde: ZWEITER_KUNDE, kundeBeiStripe: true, kontoStatus: "active", kopie: zweiteKopie });
  const { cookies, server, basis, kundenmailLauf } = await starten({ kunden, provision, protokoll, preise, veroeffentlichbarerSchluessel });
  const frage = async (methode, pfad, optionen) => {
    const { status, body } = await request(methode, `${basis}${pfad}`, optionen);
    return { status, body: body.startsWith("{") ? JSON.parse(body) : body };
  };
  const hole = (pfad, optionen = { cookie: cookies.get(KUNDE) }) => frage("GET", pfad, optionen);
  const mitVersandlauf = async (anfrage) => {
    const antwort = await anfrage;
    await kundenmailLauf();
    return antwort;
  };
  const sende = (pfad, { body = {}, angemeldet = true, als = KUNDE, versand = angemeldet } = {}) => {
    const antwort = frage("POST", pfad, { body, cookie: angemeldet ? cookies.get(als) : undefined });
    return versand ? mitVersandlauf(antwort) : antwort;
  };
  const melde = (ereignis) => mitVersandlauf(signiertSenden({ basis, pfad: WEBHOOK_PFAD, geheimnis: STRIPE_ROUTEN_GEHEIMNIS, jetztMs: jetztMs() }, ereignis));
  try {
    await withStripeStub(mitMailversand(stripe.fetchAttrappe, mails), () => lauf({ hole, sende, melde, mails, protokoll }));
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

export function betreiberLog(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));
  return { zeilenMit: (...teile) => zeilen.filter((zeile) => teile.every((teil) => zeile.includes(teil))), zeilen };
}

export function pruefeEineZeile({ zeilenMit, zeilen }, teile, wozu) {
  assert.equal(zeilenMit(...teile).length, 1, `${wozu}: genau eine Zeile mit ${teile.join(", ")}, im Log steht: ${JSON.stringify(zeilen)}`);
}

export function pruefeEineRuecknahme({ mails }) {
  assert.deepEqual(
    mails.map(({ an, betreff }) => ({ an, betreff })),
    [{ an: [KUNDE.mail], betreff: "Your cancellation has been withdrawn" }],
    "der Kunde bekommt genau eine Mail, die die Rücknahme seiner Kündigung bestätigt",
  );
  for (const zeile of ["Plan: Hermes Pro", "Price: €9.99 per month", "Next payment: 1 Jan 2030"]) {
    assert.ok(mails[0].text.includes(zeile), `die Rücknahme-Mail nennt „${zeile}“, Text: ${mails[0].text}`);
  }
}
