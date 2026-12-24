import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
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
import { PREIS_JE_TARIF, stripeAbo } from "./abo-abgleich-mit-liste.js";

export const KAUF = Object.freeze({
  sub: "vertrag-kauf-kunde",
  tenant: "t_vertrag-kauf-kunde",
  mail: "kunde@vertrag-kauf.invalid",
  stripeKunde: "cus_vertrag_kauf",
  abo: "sub_vertrag_kauf",
  publicUrl: "https://vertrag-kauf.example",
});

const RECHTSTEXTE = new URL("../../apps/web/src/data/legal/", import.meta.url);
export const rechtstext = (datei) => JSON.parse(readFileSync(new URL(datei, RECHTSTEXTE), "utf8"));

const WEBHOOK_PFAD = "/webhooks/stripe";
const STRIPE_BASIS = "https://api.stripe.test";
const BREVO_BASIS = "https://api.brevo.com";
const ABO_LISTE = "/v1/subscriptions";
const EREIGNIS_LISTE = "/v1/events";
const RUECKKEHR_PFAD = "/api/self-service/billing/return";
const SITZUNG_DAUER_S = 3600;
const LOKAL = "127.0.0.1";
const MS_PER_S = 1000;
const HTTP_CREATED = 201;
const HTTP_NICHT_DA = 404;
const HTTP_SERVERFEHLER = 500;
const ZEILEN_SQL =
  "SELECT anlass, abo_kennung, tenant_id, empfaenger, freigegeben_at, versendet_at, text FROM kundenmail WHERE tenant_id = $1 ORDER BY id";

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgTestStore, makePgStoreMitSperre, warteBis, withStripeStub;

async function laden() {
  if (config) return;
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgTestStore, makePgStoreMitSperre, warteBis }] = await importNachUmgebung(
    { VOICE_TARIFF_DEFAULT_CENTS: "6" },
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../../src/app.js"),
    () => import("../../src/kundenkonto/web-auth.js"),
    () => import("../pg-helpers.js"),
  );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeStarterPriceId: PREIS_JE_TARIF.starter,
    stripeBusinessPriceId: PREIS_JE_TARIF.business,
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosManagementApiKey: "" });
  Object.assign(config.server, { publicUrl: KAUF.publicUrl });
  Object.assign(config.mail, { smtpHost: "", brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL, mailFrom: "absender@vertrag-kauf.invalid" });
  withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);
}

export function gekauftesAbo({ id = KAUF.abo, sprache = "de", tarif = "starter", abgeschlossen, status = "active", ...weiteres } = {}) {
  const abo = stripeAbo({ id, tarif, status });
  return {
    ...abo,
    customer: KAUF.stripeKunde,
    created: abgeschlossen,
    start_date: abgeschlossen,
    metadata: { tenant_ref: KAUF.tenant, sprache },
    ...weiteres,
  };
}

export function aboAngelegt(abo, id = `evt_vertrag_${crypto.randomUUID()}`) {
  return { id, type: "customer.subscription.created", created: abo.created, data: { object: abo } };
}

export function aboGeaendert(abo, id = `evt_vertrag_${crypto.randomUUID()}`) {
  return { id, type: "customer.subscription.updated", created: abo.created, data: { object: abo } };
}

export function aboBeendet(abo, id = `evt_vertrag_${crypto.randomUUID()}`) {
  return { id, type: "customer.subscription.deleted", created: abo.created, data: { object: abo } };
}

function stripeListe(stand, ziel) {
  if (ziel.pathname === EREIGNIS_LISTE) return stand.ereignisse;
  if (ziel.pathname !== ABO_LISTE) return null;
  return ziel.searchParams.get("customer") === KAUF.stripeKunde ? stand.abos : [];
}

function anbieterAttrappe(abos, aenderungen) {
  const stand = { abos, mails: [], ereignisse: [], brevoAblehnen: 0, abgelehnt: [] };
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (ziel.origin === BREVO_BASIS) {
      const koerper = JSON.parse(optionen.body);
      if (stand.brevoAblehnen > 0) {
        stand.brevoAblehnen -= 1;
        stand.abgelehnt.push({ to: koerper.to.map((eintrag) => eintrag.email), subject: koerper.subject, text: koerper.textContent });
        aenderungen.emit("aenderung", "mail");
        return Response.json({ message: "interner Fehler" }, { status: HTTP_SERVERFEHLER });
      }
      stand.mails.push({ to: koerper.to.map((eintrag) => eintrag.email), subject: koerper.subject, text: koerper.textContent });
      aenderungen.emit("aenderung", "mail");
      return Response.json({}, { status: HTTP_CREATED });
    }
    const liste = ziel.origin === STRIPE_BASIS && methode === "GET" ? stripeListe(stand, ziel) : null;
    return liste ? Response.json({ object: "list", data: liste, has_more: false }) : Response.json({}, { status: HTTP_NICHT_DA });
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

async function kundeOhneAboAnlegen({ store, db, runner }, laufendesAbo) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KAUF.tenant]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'suspended', $2)`, [KAUF.tenant, KAUF.sub]);
  await store.init();
  await store.setTenantStripe(KAUF.tenant, { customerId: KAUF.stripeKunde });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: KAUF.sub, email: KAUF.mail });
  if (tenantId !== KAUF.tenant) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${KAUF.tenant}`);
  if (laufendesAbo) {
    await store.setTenantSubscription(KAUF.tenant, { zustand: "aktiv", subscriptionId: laufendesAbo.id, planSlug: "starter" });
    await accounts.setStatus(KAUF.tenant, "active");
  }
  return accounts;
}

async function sitzungsCookie(runner) {
  const sitzung = await webAuth.makeSessions(runner).create({ sub: KAUF.sub, tenantId: KAUF.tenant, ttlSeconds: SITZUNG_DAUER_S });
  return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(sitzung.id, WEB_SITZUNGS_GEHEIMNIS))}`;
}

function speicherMitAbsturz(store) {
  const zustand = { kaputt: false, getroffen: 0 };
  const speicher = {
    ...store,
    setTenantSubscription: async (tenant, patch) => {
      if (zustand.kaputt && patch?.subscriptionId) {
        zustand.getroffen += 1;
        throw new Error("Absturz vor dem Schreiben der Kopie");
      }
      return store.setTenantSubscription(tenant, patch);
    },
  };
  return { speicher, zustand };
}

function aufzeichnenderZeitplan() {
  const plaene = new Map();
  return { plaene, plane: async (name, intervallMs, lauf) => void plaene.set(name, { intervallMs, ...lauf }) };
}

async function hermesStarten(t, { store, runner }, { aenderungen, zeitplan, provisioniert }) {
  const app = express();
  installGlobalMiddleware({ app, config });
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config,
    store,
    audit: () => {},
    provision: async (tenant) => {
      provisioniert.push(tenant);
      return { ok: true, wert: { reason: "queued" } };
    },
    createPortalRunner: () => beobachteterRunner(runner, aenderungen),
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan,
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((zu) => server.close(zu)));
  return { basis: `http://${LOKAL}:${server.address().port}`, zeitplaeneAnmelden };
}

async function signiertSenden(basis, ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const { headers } = await request("GET", `${basis}/`);
  const zeit = Math.floor(Date.parse(headers.date) / MS_PER_S);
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

function instanzSteuerung(t, hermes, zeitplan) {
  let angemeldet = null;
  const lauf = async (name) => {
    angemeldet ??= hermes.zeitplaeneAnmelden();
    await angemeldet;
    const plan = zeitplan.plaene.get(name);
    assert.ok(plan, `der Zeitplan ${name} ist angemeldet; angemeldet sind: ${[...zeitplan.plaene.keys()].join(", ")}`);
    await plan.lauf();
  };
  return { basis: hermes.basis, lauf, sende: (ereignis) => signiertSenden(hermes.basis, ereignis) };
}

async function zweiteInstanzStarten(t, pg, { aenderungen, provisioniert }) {
  const store = makePgStoreMitSperre(pg.runner);
  await store.init();
  const zeitplan = aufzeichnenderZeitplan();
  const hermes = await hermesStarten(t, { store, runner: pg.runner }, { aenderungen, zeitplan, provisioniert });
  return instanzSteuerung(t, hermes, zeitplan);
}

function stripeMeldet(anbieter, neueAbos) {
  anbieter.abos.splice(0, anbieter.abos.length, ...neueAbos);
  for (const abo of neueAbos) anbieter.ereignisse.push(aboGeaendert(abo));
}

async function kehreZurueck(basis, cookie, plan = "starter") {
  const antwort = await request("GET", `${basis}${RUECKKEHR_PFAD}?session_id=cs_vertrag_kauf&plan=${plan}`, { cookie });
  return { status: antwort.status, ziel: antwort.location };
}

export async function mitHermes(t, { abos, laufendesAbo = null, zweiteInstanz = false }, ablauf) {
  await laden();
  const aenderungen = new EventEmitter();
  const anbieter = anbieterAttrappe(abos, aenderungen);
  await withStripeStub(anbieter.fetch, async () => {
    const pg = await makePgTestStore();
    const accounts = await kundeOhneAboAnlegen(pg, laufendesAbo);
    const { speicher, zustand: absturz } = speicherMitAbsturz(pg.store);
    const zeitplan = aufzeichnenderZeitplan();
    const provisioniert = [];
    const erste = instanzSteuerung(t, await hermesStarten(t, { store: speicher, runner: pg.runner }, { aenderungen, zeitplan, provisioniert }), zeitplan);
    const zweite = zweiteInstanz ? await zweiteInstanzStarten(t, pg, { aenderungen, provisioniert }) : null;
    const zeilen = async () => (await pg.db.query(ZEILEN_SQL, [KAUF.tenant])).rows;
    const freigegebeneVersendet = () =>
      warteBis(t, { quellen: [aenderungen] }, async () =>
        (await zeilen()).every((zeile) => zeile.freigegeben_at === null || zeile.versendet_at !== null),
      );
    const kundenmailLauf = async (instanz = erste) => {
      await instanz.lauf("kundenmail");
      await freigegebeneVersendet();
    };
    const cookie = await sitzungsCookie(pg.runner);
    await ablauf({
      ...pg,
      anbieter,
      provisioniert,
      erste,
      zweite,
      sende: erste.sende,
      kundenmailLauf,
      kundenmailLaufOhneWarten: (instanz = erste) => instanz.lauf("kundenmail"),
      warteBisGilt: (bedingung) => warteBis(t, { quellen: [aenderungen] }, bedingung),
      brevoLehntNaechsteAb: (anzahl = 1) => {
        anbieter.brevoAblehnen = anzahl;
      },
      kontoadresseAendern: (adresse) => accounts.upsertOnFirstLogin({ sub: KAUF.sub, email: adresse }),
      freigegebeneVersendet,
      stuendlicherAbgleich: (instanz = erste) => instanz.lauf("abgleich"),
      stripeMeldet: (neueAbos) => stripeMeldet(anbieter, neueAbos),
      kehreZurueck: (plan) => kehreZurueck(erste.basis, cookie, plan),
      zeilen,
      kontoStatus: async () => (await accounts.resolve(KAUF.sub))?.status,
      kopieStuerztAb: () => {
        absturz.kaputt = true;
        return () => {
          absturz.kaputt = false;
          return absturz.getroffen;
        };
      },
      mailsAnKunden: () => anbieter.mails.filter((mail) => mail.to.includes(KAUF.mail)),
    });
    await pg.store.drainFlushes();
  });
}

export function datumBerlin(sekunden, locale) {
  return new Intl.DateTimeFormat(locale, { timeZone: "Europe/Berlin", dateStyle: "medium" }).format(new Date(sekunden * MS_PER_S));
}
