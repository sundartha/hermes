import express from "express";

import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import {
  BREVO_ABO_MESSUNG_SCHLUESSEL,
  STRIPE_GRUNDUMGEBUNG_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { makeStripeStub } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { signiertSenden } from "./stripe-meldung-senden.js";

export const KUNDE = Object.freeze({ sub: "sub-abo-verwalten", tenant: "t_sub-abo-verwalten", mail: "kunde@abo-verwalten.invalid", stripe: "cus_abo_verwalten", abo: "sub_abo_verwalten" });
export const PREIS_KENNUNG = Object.freeze({ starter: "price_starter_verwalten", business: "price_pro_verwalten" });

const LOKAL = "127.0.0.1";
const WEBHOOK_PFAD = "/webhooks/stripe";
const BREVO_BASIS = "https://api.brevo.com";
const HTTP_CREATED = 201;
const SITZUNG_DAUER_S = 3600;
const BASIS = webLoginBasisKonfiguration("https://api.workos.test");
const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

function konfiguration() {
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...BASIS.auth, workosManagementApiKey: "" },
    server: { ...config.server, publicUrl: "https://abo-verwalten.test", webDistDir: "" },
    billing: {
      ...config.billing,
      paymentEnabled: true,
      stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
      stripeStarterPriceId: PREIS_KENNUNG.starter,
      stripeBusinessPriceId: PREIS_KENNUNG.business,
    },
    safety: { ...config.safety, ...BASIS.safety },
    mail: { ...config.mail, smtpHost: "", brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL, mailFrom: "absender@abo-verwalten.invalid" },
  };
}

async function anmelden(runner, kontoStatus) {
  const accounts = makeAccounts(runner);
  await accounts.upsertOnFirstLogin({ sub: KUNDE.sub, email: KUNDE.mail });
  await accounts.setStatus(KUNDE.tenant, kontoStatus);
  const { id } = await makeSessions(runner).create({ sub: KUNDE.sub, tenantId: KUNDE.tenant, ttlSeconds: SITZUNG_DAUER_S });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, BASIS.auth.sessionSecret))}`;
}

async function starten({ kundeBeiStripe, kontoStatus, kopie, protokoll }) {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: KUNDE.tenant, status: "active", idpSubject: KUNDE.sub });
  store.save();
  await store.drainFlushes();
  if (kundeBeiStripe) await store.setTenantStripe(KUNDE.tenant, { customerId: KUNDE.stripe });
  await store.setTenantSubscription(KUNDE.tenant, kopie);
  const app = express();
  app.use(express.json({ verify: (req, _res, rohtext) => Object.assign(req, { rawBody: rohtext }) }));
  const laeufe = new Map();
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(),
    store,
    audit: (aktion, _req, angaben) => protokoll.push(`${aktion} ${angaben ?? ""}`),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => void laeufe.set(name, lauf) },
  });
  const cookie = await anmelden(runner, kontoStatus);
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  let angemeldet = null;
  const kundenmailLauf = async () => {
    angemeldet ??= zeitplaeneAnmelden();
    await angemeldet;
    await laeufe.get("kundenmail")();
  };
  return { cookie, server, kundenmailLauf, basis: `http://${LOKAL}:${server.address().port}` };
}

function mitMailversand(stripeAntwort, mails) {
  return async (adresse, optionen = {}) => {
    if (new URL(String(adresse)).origin !== BREVO_BASIS) return stripeAntwort(adresse, optionen);
    const { to, subject, textContent } = JSON.parse(optionen.body);
    mails.push({ an: to.map(({ email }) => email), betreff: subject, text: textContent });
    return Response.json({}, { status: HTTP_CREATED });
  };
}

export async function mitAngemeldetemKunden({ stripe, kundeBeiStripe = true, kontoStatus = "active", kopie }, lauf) {
  const [mails, protokoll] = [[], []];
  const { cookie, server, basis, kundenmailLauf } = await starten({ kundeBeiStripe, kontoStatus, kopie, protokoll });
  const frage = async (methode, pfad, optionen) => {
    const { status, body } = await request(methode, `${basis}${pfad}`, optionen);
    return { status, body: body.startsWith("{") ? JSON.parse(body) : body };
  };
  const hole = (pfad, optionen = { cookie }) => frage("GET", pfad, optionen);
  const mitVersandlauf = async (anfrage) => {
    const antwort = await anfrage;
    await kundenmailLauf();
    return antwort;
  };
  const sende = (pfad, { body = {}, angemeldet = true } = {}) => {
    const antwort = frage("POST", pfad, { body, cookie: angemeldet ? cookie : undefined });
    return angemeldet ? mitVersandlauf(antwort) : antwort;
  };
  const melde = (ereignis) => mitVersandlauf(signiertSenden({ basis, pfad: WEBHOOK_PFAD, geheimnis: STRIPE_ROUTEN_GEHEIMNIS }, ereignis));
  try {
    await withStripeStub(mitMailversand(stripe.fetchAttrappe, mails), () => lauf({ hole, sende, melde, mails, protokoll }));
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}
