import { EventEmitter } from "node:events";

import express from "express";

import { config } from "../../src/config.ts";
import { sendeVorfall } from "../../src/anrufe/eingang.ts";
import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { makeBillingRoutes } from "../../src/routes/api-billing.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WORKOS_VERWALTUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { makeStripeStub } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, bisDatenbankRuhig, makePgTestStore, warteBis } from "../pg-helpers.js";
import { neuerBrowser } from "./kasse-im-browser.js";
import { ALARM_PFAD, anbieterMitKaeufen } from "./kauf-ohne-anmeldung-anbieter.js";
import { abmelden, kaufCookie, ueberWorkosAnmelden, zurueckkehren } from "./rueckkehr-nach-kauf.js";
import { signiertSenden } from "./stripe-meldung-senden.js";

const WORKOS_BASIS = "https://api.workos.test";
const STRIPE_PFAD = "/webhooks/stripe";
const LOKAL = "127.0.0.1";
const FREMDE_SEITE = "https://fremd.example";
const ALARM_EINGANG = `http://${LOKAL}:9${ALARM_PFAD}`;

const PUBLIC_URL = "https://hermes.ohne-anmeldung.test";
export const EINRICHTUNG_PREIS = "price_einrichtung_ohne_anmeldung";
export const VEROEFFENTLICHBARER_SCHLUESSEL = "pk_test_ohne_anmeldung_oeffentlich";

export const PREIS = Object.freeze({ starter: "price_starter_ohne_anmeldung", business: "price_business_ohne_anmeldung" });

const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

function konfiguration({ adminEmails = [], workosSchluessel = WORKOS_VERWALTUNG_SCHLUESSEL, provisioningCountry = config.provisioning.provisioningCountry } = {}) {
  const basis = webLoginBasisKonfiguration(WORKOS_BASIS);
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...basis.auth, adminEmails, workosManagementApiKey: workosSchluessel },
    server: { ...config.server, publicUrl: PUBLIC_URL, webDistDir: "" },
    billing: {
      ...config.billing,
      stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
      stripeStarterPriceId: PREIS.starter,
      stripeBusinessPriceId: PREIS.business,
      stripeNumberSetupPriceId: EINRICHTUNG_PREIS,
      stripePublishableKey: VEROEFFENTLICHBARER_SCHLUESSEL,
      stripeCustomerRetryDelayMs: 0,
      betterstackAlertUrl: ALARM_EINGANG,
    },
    safety: { ...config.safety, ...basis.safety },
    provisioning: { ...config.provisioning, provisioningCountry },
  };
}

const BESTAND = Object.freeze({
  mandanten: `SELECT * FROM tenant WHERE id <> '${BOOTSTRAP_TENANT_ID}' ORDER BY id`,
  konten: "SELECT * FROM account ORDER BY sub",
  willkommensmails: "SELECT tenant_id, sprache FROM kundenmail WHERE anlass = 'willkommen' ORDER BY tenant_id",
});

async function bestandLesen(db, anbieter) {
  const zeilen = {};
  for (const [name, sql] of Object.entries(BESTAND)) zeilen[name] = (await db.query(sql)).rows.map((zeile) => ({ ...zeile }));
  return { ...zeilen, workosNutzer: structuredClone(anbieter.workos.nutzer) };
}

const LAND_DES_MANDANTEN = "SELECT country, timezone FROM tenant WHERE id = $1";

async function starten(t, anbieter, einstellungen) {
  const eigene = konfiguration(einstellungen);
  const { store, db, runner } = await makePgTestStore();
  const bestellt = [];
  const landBeimBestellen = [];
  const audits = [];
  const plaene = new Map();
  const abgleich = Object.assign(new EventEmitter(), { beendet: 0 });
  const protokollieren = (aktion, _req, einzelheit) => audits.push(`${aktion} ${einzelheit}`);
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ verify: (req, _res, rawBody) => Object.assign(req, { rawBody }) }));
  const betreiberzugang = await wireWebLogin({
    app,
    config: eigene,
    store,
    audit: protokollieren,
    provision: async (mandant) => {
      bestellt.push(mandant);
      landBeimBestellen.push({ mandant, ...(await db.query(LAND_DES_MANDANTEN, [mandant])).rows[0] });
      return { ok: true, wert: { reason: "queued" } };
    },
    createPortalRunner: () => runner,
    stripeWebhookPath: STRIPE_PFAD,
    appPath: "/app",
    sendeAlarm: () => {},
    sendeVorfall,
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => void plaene.set(name, lauf) },
    anrufAbschluss: {
      abgleichen: async () => {
        abgleich.beendet += 1;
        abgleich.emit("aenderung");
      },
    },
  });
  app.use(makeBillingRoutes({ config: eigene, store, operatorAuth: betreiberzugang }));
  const provisioning = { queueProvisioning: async () => ({ ok: true, wert: { jobId: "job_test" } }), runProvisioningDrainExclusive: async () => {} };
  app.use(makeOnboardRoutes({ store, config: eigene, audit: protokollieren, provisioning, operatorAuth: betreiberzugang }));
  await betreiberzugang.zeitplaeneAnmelden();
  await warteBis(t, { quellen: [abgleich] }, () => abgleich.beendet > 0);
  await bisDatenbankRuhig(runner);
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  const basis = `http://${LOKAL}:${server.address().port}`;
  const danachRuhig = async (arbeit) => {
    const ergebnis = await arbeit();
    await bisDatenbankRuhig(runner);
    return ergebnis;
  };
  return {
    store,
    db,
    bestellt,
    landBeimBestellen,
    audits,
    anbieter,
    bestand: () => bestandLesen(db, anbieter),
    stripeMeldet: (ereignis) => danachRuhig(() => signiertSenden({ basis, pfad: STRIPE_PFAD, geheimnis: STRIPE_ROUTEN_GEHEIMNIS }, ereignis)),
    stuendlicherLauf: () => danachRuhig(() => plaene.get("abgleich")()),
    anmelden: (nutzer) => danachRuhig(() => ueberWorkosAnmelden(basis, anbieter, nutzer)),
    abmelden: (cookies) => danachRuhig(() => abmelden(basis, cookies)),
    neuerBrowser: (anschluss) => neuerBrowser({ basis, publicUrl: PUBLIC_URL, danachRuhig }, anschluss),
    kaufCookie: (kauf) => kaufCookie(kauf, eigene.auth.sessionSecret),
    zurueck: (kauf, cookies = [kaufCookie(kauf, eigene.auth.sessionSecret)]) => danachRuhig(() => zurueckkehren(basis, kauf, cookies)),
    hole: (pfad, cookie) => request("GET", `${basis}${pfad}`, { cookie }),
    sende: (pfad, cookie, body) => danachRuhig(() => request("POST", `${basis}${pfad}`, { cookie, body })),
    sendeVonFremderSeite: (pfad, cookie, body) => danachRuhig(() => request("POST", `${basis}${pfad}`, { cookie, body, origin: FREMDE_SEITE })),
    schliessen: () => new Promise((zu) => server.close(zu)),
  };
}

export async function mitHermes(t, ablauf, einstellungen) {
  const protokoll = [];
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, (...teile) => protokoll.push(teile.map(String).join(" ")));
  const anbieter = anbieterMitKaeufen({ workosSchluessel: WORKOS_VERWALTUNG_SCHLUESSEL });
  await withStripeStub(anbieter.fetchAttrappe, async () => {
    const hermes = await starten(t, anbieter, einstellungen);
    try {
      await ablauf({ ...hermes, protokoll });
    } finally {
      await hermes.schliessen();
    }
  });
}
