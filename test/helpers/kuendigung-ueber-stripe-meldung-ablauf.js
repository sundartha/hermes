import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import {
  BREVO_ABO_MESSUNG_SCHLUESSEL,
  STRIPE_ABGLEICH_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { PERIODE, PREIS_JE_TARIF, stripeAbo } from "./abo-abgleich-mit-liste.js";

export const KUENDIGUNG = Object.freeze({
  sub: "kuendigung-stripe-kunde",
  tenant: "t_kuendigung-stripe-kunde",
  mail: "kunde@kuendigung-stripe.invalid",
  stripeKunde: "cus_kuendigung_stripe",
  abo: "sub_kuendigung_stripe",
  publicUrl: "https://kuendigung-stripe.example",
  periodenende: PERIODE.ende,
  textfassungDeutsch: "widerruf-beginn-v1-de",
  textfassungEnglisch: "widerruf-beginn-v1-en",
  textfassungOhneSprache: "widerruf-beginn-v1",
});

export const BETREFF = Object.freeze({
  deutsch: "Bestätigung deiner Kündigung",
  englisch: "Confirmation of your cancellation",
});

const WEBHOOK_PFAD = "/webhooks/stripe";
const STRIPE_BASIS = "https://api.stripe.test";
const BREVO_BASIS = "https://api.brevo.com";
const ABO_LISTE = "/v1/subscriptions";
const LOKAL = "127.0.0.1";
const SITZUNG_DAUER_S = 3600;
const MS_PER_S = 1000;
const HTTP_CREATED = 201;
const HTTP_NICHT_DA = 404;
const HTTP_ANBIETER_WEG = 503;
const OFFENE_KUNDENMAIL_SQL =
  "SELECT 1 FROM kundenmail WHERE tenant_id = $1 AND freigegeben_at IS NOT NULL AND versendet_at IS NULL AND entfallen_at IS NULL";

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgTestStore, warteBis, withStripeStub, jetztMs;

async function laden() {
  if (config) return;
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgTestStore, warteBis }, { jetztMs }] = await importNachUmgebung(
    { VOICE_TARIFF_DEFAULT_CENTS: "6" },
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../../src/app.js"),
    () => import("../../src/kundenkonto/web-auth.js"),
    () => import("../pg-helpers.js"),
    () => import("../../src/utils/zeitquelle.ts"),
  );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeStarterPriceId: PREIS_JE_TARIF.starter,
    stripeBusinessPriceId: PREIS_JE_TARIF.business,
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosManagementApiKey: "" });
  Object.assign(config.server, { publicUrl: KUENDIGUNG.publicUrl });
  Object.assign(config.mail, { smtpHost: "", brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL, mailFrom: "absender@kuendigung-stripe.invalid" });
  withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);
}

export function gekuendigtesAbo({ metadata, kuendigungZumEnde = true } = {}) {
  const abo = stripeAbo({ id: KUENDIGUNG.abo, kuendigungZumEnde });
  const sprachangabe = metadata ?? { sprache: "de" };
  return { ...abo, customer: KUENDIGUNG.stripeKunde, metadata: { tenant_ref: KUENDIGUNG.tenant, ...sprachangabe } };
}

function brevoAntwort(stand, optionen) {
  if (!stand.brevoErreichbar) return Response.json({}, { status: HTTP_ANBIETER_WEG });
  const koerper = JSON.parse(optionen.body);
  stand.mails.push({ to: koerper.to.map((eintrag) => eintrag.email), subject: koerper.subject, text: koerper.textContent });
  return Response.json({}, { status: HTTP_CREATED });
}

function stripeAntwort(stand, { ziel, methode, optionen }) {
  if (methode === "GET" && ziel.pathname === ABO_LISTE) {
    const passt = ziel.searchParams.get("customer") === KUENDIGUNG.stripeKunde;
    return Response.json({ object: "list", data: passt ? stand.abos : [], has_more: false });
  }
  if (methode !== "GET") stand.stripeSchreibzugriffe.push({ pfad: ziel.pathname, koerper: String(optionen.body ?? "") });
  return Response.json({}, { status: HTTP_NICHT_DA });
}

function anbieterAttrappe(abos) {
  const stand = { abos, mails: [], stripeSchreibzugriffe: [], brevoErreichbar: true };
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (ziel.origin === BREVO_BASIS) return brevoAntwort(stand, optionen);
    if (ziel.origin === STRIPE_BASIS) return stripeAntwort(stand, { ziel, methode, optionen });
    return Response.json({}, { status: HTTP_NICHT_DA });
  };
  return stand;
}

function beobachteterRunner(runner, aenderungen) {
  return {
    ...runner,
    withClient: async (fn) => {
      try {
        return await runner.withClient(fn);
      } finally {
        aenderungen.emit("aenderung", "datenbank");
      }
    },
  };
}

async function kundeAnlegen({ store, db, runner }, kopie) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUENDIGUNG.tenant]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2)`, [KUENDIGUNG.tenant, KUENDIGUNG.sub]);
  await store.init();
  await store.setTenantStripe(KUENDIGUNG.tenant, { customerId: KUENDIGUNG.stripeKunde });
  await store.setTenantSubscription(KUENDIGUNG.tenant, {
    dauerhaft: true,
    zustand: "aktiv",
    planSlug: "starter",
    subscriptionId: KUENDIGUNG.abo,
    currentPeriodStart: PERIODE.beginn,
    currentPeriodEnd: PERIODE.ende,
    cancelAtPeriodEnd: false,
    ...kopie,
  });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: KUENDIGUNG.sub, email: KUENDIGUNG.mail });
  if (tenantId !== KUENDIGUNG.tenant) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${KUENDIGUNG.tenant}`);
  await accounts.setStatus(KUENDIGUNG.tenant, "active");
  const sitzung = await webAuth.makeSessions(runner).create({ sub: KUENDIGUNG.sub, tenantId: KUENDIGUNG.tenant, ttlSeconds: SITZUNG_DAUER_S });
  return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(sitzung.id, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function hermesStarten(t, { store, runner }, aenderungen) {
  const laeufe = new Map();
  const app = express();
  installGlobalMiddleware({ app, config });
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config,
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => beobachteterRunner(runner, aenderungen),
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => void laeufe.set(name, lauf) },
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((zu) => server.close(zu)));
  return { basis: `http://${LOKAL}:${server.address().port}`, zeitplaeneAnmelden, laeufe };
}

async function signiertSenden(basis, ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(jetztMs() / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const ziel = new URL(`${basis}${WEBHOOK_PFAD}`);
  const kopf = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(rumpf), "Stripe-Signature": `t=${zeit},v1=${mac}` };
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist({ hostname: ziel.hostname, port: ziel.port, path: ziel.pathname, method: "POST", headers: kopf }, (antwort) => {
      antwort.resume();
      antwort.on("end", () => fertig({ status: antwort.statusCode }));
    });
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

export function aboGeaendert(abo) {
  return {
    id: `evt_kuendigung_${crypto.randomUUID()}`,
    type: "customer.subscription.updated",
    created: PERIODE.beginn,
    data: { object: abo },
  };
}

export async function mitHermes(t, { abos, kopie = {}, ohneMailer = false }, lauf) {
  await laden();
  config.mail.brevoApiKey = ohneMailer ? "" : BREVO_ABO_MESSUNG_SCHLUESSEL;
  const anbieter = anbieterAttrappe(abos);
  await withStripeStub(anbieter.fetch, async () => {
    const pg = await makePgTestStore();
    const aenderungen = new EventEmitter();
    const cookie = await kundeAnlegen(pg, kopie);
    const hermes = await hermesStarten(t, pg, aenderungen);
    let angemeldet = null;
    const kundenmailVersuch = async () => {
      angemeldet ??= hermes.zeitplaeneAnmelden();
      await angemeldet;
      const versand = hermes.laeufe.get("kundenmail");
      assert.ok(versand, `der Zeitplan kundenmail ist angemeldet; angemeldet sind: ${[...hermes.laeufe.keys()].join(", ")}`);
      await versand();
    };
    await lauf({
      ...pg,
      anbieter,
      cookie,
      basis: hermes.basis,
      sende: (ereignis) => signiertSenden(hermes.basis, ereignis),
      setzeAbos: (liste) => {
        anbieter.abos = liste;
      },
      brevoFaelltAus: () => {
        anbieter.brevoErreichbar = false;
      },
      brevoIstZurueck: () => {
        anbieter.brevoErreichbar = true;
      },
      post: (pfad, body) => request("POST", `${hermes.basis}${pfad}`, { cookie, body }),
      kundenmailVersuch,
      kundenmailLauf: async () => {
        await kundenmailVersuch();
        await warteBis(t, { quellen: [aenderungen] }, async () => {
          const { rows } = await pg.db.query(OFFENE_KUNDENMAIL_SQL, [KUENDIGUNG.tenant]);
          return rows.length === 0;
        });
      },
    });
    await pg.store.drainFlushes();
  });
}

export function wirkungsdatum(locale) {
  const format = new Intl.DateTimeFormat(locale, { timeZone: "Europe/Berlin", dateStyle: "medium" });
  return format.format(new Date(KUENDIGUNG.periodenende * MS_PER_S));
}

export function pruefeDeutscheMail(mail) {
  assert.deepEqual(mail.to, [KUENDIGUNG.mail], "die Bestätigung geht an die Kontoadresse");
  assert.equal(mail.subject, BETREFF.deutsch, "Sprache de am Abo ergibt den deutschen Betreff");
  assert.ok(mail.text.includes(`Endet am: ${wirkungsdatum("de-DE")}`), `der Text nennt das Periodenende als Wirkungsdatum: ${mail.text}`);
}

export function pruefeEnglischeMail(mail) {
  assert.deepEqual(mail.to, [KUENDIGUNG.mail], "die Bestätigung geht an die Kontoadresse");
  assert.equal(mail.subject, BETREFF.englisch, "ohne deutsche Sprachangabe am Abo kommt der englische Betreff");
  assert.ok(mail.text.includes(`Ends on: ${wirkungsdatum("en-GB")}`), `der Text nennt das Periodenende als Wirkungsdatum: ${mail.text}`);
}
