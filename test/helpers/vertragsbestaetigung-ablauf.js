import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { aboWieStripe, expandZuTief } from "../gemeinsam/stripe-kaufrechnung.js";
import { stripeKundenWarteschlange } from "../gemeinsam/stripe-kunden-warteschlange.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import {
  BREVO_ABO_MESSUNG_SCHLUESSEL,
  STRIPE_ABGLEICH_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { PREIS_JE_TARIF, stripeAbo } from "./abo-abgleich-mit-liste.js";
import { kontingentAus } from "./freie-minuten.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";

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
export const VORFALL_ADRESSE = "https://vorfall.kundenmail.invalid/meldung";
const ABO_LISTE = "/v1/subscriptions";
const EREIGNIS_LISTE = "/v1/events";
const RUECKKEHR_PFAD = "/api/self-service/billing/return";
const SITZUNG_DAUER_S = 3600;
const LOKAL = "127.0.0.1";
const MS_PER_S = 1000;
const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_UNGUELTIGE_ANFRAGE = 400;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_NICHT_DA = 404;
const HTTP_ZU_VIELE_ANFRAGEN = 429;
const HTTP_SERVERFEHLER = 500;
const BREVO_DOPPELSCHUTZ_MS = 15 * 60 * 1000;
const ZEILEN_SQL =
  "SELECT * FROM kundenmail WHERE tenant_id = $1 ORDER BY id";

let config,
  wireWebLogin,
  installGlobalMiddleware,
  webAuth,
  makePgTestStore,
  makePgStoreMitSperre,
  warteBis,
  withStripeStub,
  sendBootstrapAlertSms,
  makeMemoryQueue;

async function laden() {
  if (config) return;
  [
    { config },
    { wireWebLogin },
    { installGlobalMiddleware },
    webAuth,
    { makePgTestStore, makePgStoreMitSperre, warteBis },
    { sendBootstrapAlertSms },
    { makeMemoryQueue },
  ] = await importNachUmgebung(
    { VOICE_TARIFF_DEFAULT_CENTS: "6" },
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../../src/app.js"),
    () => import("../../src/kundenkonto/web-auth.js"),
    () => import("../pg-helpers.js"),
    () => import("../../src/anrufe/eingang.ts"),
    () => import("../../src/nummern/eingang.ts"),
  );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeStarterPriceId: PREIS_JE_TARIF.starter,
    stripeBusinessPriceId: PREIS_JE_TARIF.business,
    minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "30", MINUTEN_PRO: "120" }),
    betterstackAlertUrl: VORFALL_ADRESSE,
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosManagementApiKey: "" });
  Object.assign(config.server, { publicUrl: KAUF.publicUrl });
  Object.assign(config.mail, {
    smtpHost: "",
    brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL,
    mailFrom: "absender@vertrag-kauf.invalid",
  });
  withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);
}

export function gekauftesAbo({
  id = KAUF.abo,
  sprache = "de",
  tarif = "starter",
  abgeschlossen,
  status = "active",
  betrag,
  beginn,
  ende,
  ...weiteres
} = {}) {
  const abo = stripeAbo({ id, tarif, status, betrag, beginn, ende });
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
  return { id, type: "customer.subscription.created", created: abo.created, data: { object: aboWieStripe(abo) } };
}

export function aboGeaendert(abo, id = `evt_vertrag_${crypto.randomUUID()}`) {
  return { id, type: "customer.subscription.updated", created: abo.created, data: { object: aboWieStripe(abo) } };
}

export function aboBeendet(abo, id = `evt_vertrag_${crypto.randomUUID()}`) {
  return { id, type: "customer.subscription.deleted", created: abo.created, data: { object: aboWieStripe(abo) } };
}

function stripeListe(stand, ziel) {
  if (ziel.pathname === EREIGNIS_LISTE) return stand.ereignisse;
  if (ziel.pathname !== ABO_LISTE) return null;
  return ziel.searchParams.get("customer") === KAUF.stripeKunde ? stand.abos.map((abo) => aboWieStripe(abo, ziel)) : [];
}

function stripeAntwort(stand, ziel) {
  if (expandZuTief(ziel))
    return Response.json({ error: { code: "property_expansion_max_depth" } }, { status: HTTP_UNGUELTIGE_ANFRAGE });
  const liste = stripeListe(stand, ziel);
  return liste
    ? Response.json({ object: "list", data: liste, has_more: false })
    : Response.json({}, { status: HTTP_NICHT_DA });
}

const BREVO_STOERUNGEN = Object.freeze({
  ungueltigeAnfrage: () => Response.json({ code: "invalid_parameter" }, { status: HTTP_UNGUELTIGE_ANFRAGE }),
  nichtAngemeldet: () => Response.json({ code: "unauthorized" }, { status: HTTP_NICHT_ANGEMELDET }),
  zuVieleAnfragen: () => Response.json({ code: "too_many_requests" }, { status: HTTP_ZU_VIELE_ANFRAGEN }),
  serverfehler: () => Response.json({ code: "internal_error" }, { status: HTTP_SERVERFEHLER }),
  zeitueberschreitung: () => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  },
});

const anhaengeAus = ({ attachment = [] }) => attachment.map(({ name, content }) => ({ name, inhalt: content }));

function brevoAntwort(stand, koerper, aenderungen) {
  const schluessel = koerper.headers?.IdempotencyKey ?? null;
  stand.brevoAnfragen.push({
    schluessel,
    zeitMs: jetztMs(),
    to: koerper.to.map((eintrag) => eintrag.email),
  });
  if (stand.brevoAblehnen.shift()) {
    stand.abgelehnt.push({
      to: koerper.to.map((eintrag) => eintrag.email),
      subject: koerper.subject,
      text: koerper.textContent,
      html: koerper.htmlContent,
      anhaenge: anhaengeAus(koerper),
    });
    aenderungen.emit("aenderung", "mail");
    return Response.json({ message: "interner Fehler" }, { status: HTTP_SERVERFEHLER });
  }
  const stoerung = stand.brevoAusgefallen ? "serverfehler" : stand.brevoStoerungen.shift();
  if (stoerung) return BREVO_STOERUNGEN[stoerung]();
  const angenommen = schluessel ? stand.brevoAngenommen.get(schluessel) : null;
  if (angenommen && jetztMs() - angenommen.zeitMs < BREVO_DOPPELSCHUTZ_MS) {
    return Response.json({ messageId: angenommen.messageId }, { status: HTTP_CREATED });
  }
  const messageId = `<${crypto.randomUUID()}@smtp-relay.mailin.fr>`;
  if (schluessel) stand.brevoAngenommen.set(schluessel, { messageId, zeitMs: jetztMs() });
  stand.mails.push({
    to: koerper.to.map((eintrag) => eintrag.email),
    subject: koerper.subject,
    text: koerper.textContent,
    html: koerper.htmlContent,
    anhaenge: anhaengeAus(koerper),
    messageId,
  });
  aenderungen.emit("aenderung", "mail");
  return Response.json({ messageId }, { status: HTTP_CREATED });
}

function anbieterAttrappe(abos, aenderungen) {
  const stand = {
    abos,
    mails: [],
    ereignisse: [],
    brevoAnfragen: [],
    brevoStoerungen: [],
    brevoAusgefallen: false,
    brevoAngenommen: new Map(),
    brevoAblehnen: [],
    abgelehnt: [],
    vorfaelle: [],
  };
  stand.brevoScheitert = (...arten) => {
    for (const art of arten)
      assert.ok(BREVO_STOERUNGEN[art], `Testaufbau: unbekannte Störung ${art}`);
    stand.brevoStoerungen.push(...arten);
  };
  stand.brevoFaelltAus = () => {
    stand.brevoAusgefallen = true;
    return () => {
      stand.brevoAusgefallen = false;
    };
  };
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (ziel.origin === BREVO_BASIS)
      return brevoAntwort(stand, JSON.parse(optionen.body), aenderungen);
    if (ziel.origin === new URL(VORFALL_ADRESSE).origin && methode === "POST") {
      stand.vorfaelle.push({ adresse: ziel.href, koerper: JSON.parse(optionen.body) });
      aenderungen.emit("aenderung", "vorfall");
      return Response.json({}, { status: HTTP_OK });
    }
    return ziel.origin === STRIPE_BASIS && methode === "GET"
      ? stripeAntwort(stand, ziel)
      : Response.json({}, { status: HTTP_NICHT_DA });
  };
  return stand;
}

function gestoerterClient(client, stoerungen) {
  return new Proxy(client, {
    get(ziel, name) {
      if (name === "query") {
        return (sql, ...weiteres) => {
          const treffer = stoerungen.findIndex(({ muster }) => muster.test(String(sql)));
          if (treffer < 0) return ziel.query(sql, ...weiteres);
          const [{ vorher }] = stoerungen.splice(treffer, 1);
          if (!vorher) return Promise.reject(new Error("Absturz beim Schreiben in die Datenbank"));
          return ziel.ohneAusleihe(vorher).then(() => ziel.query(sql, ...weiteres));
        };
      }
      const wert = Reflect.get(ziel, name);
      return typeof wert === "function" ? wert.bind(ziel) : wert;
    },
  });
}

function beobachteterRunner(runner, aenderungen, stoerungen = []) {
  return {
    ...runner,
    withClient: async (fn) => {
      try {
        return await runner.withClient((client) =>
          fn(stoerungen.length ? gestoerterClient(client, stoerungen) : client),
        );
      } finally {
        aenderungen.emit("aenderung", "datenbank");
      }
    },
  };
}

async function kundeOhneAboAnlegen({ store, db, runner }, laufendesAbo) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KAUF.tenant]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'suspended', $2)`, [
    KAUF.tenant,
    KAUF.sub,
  ]);
  await store.init();
  await store.setTenantStripe(KAUF.tenant, { customerId: KAUF.stripeKunde });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: KAUF.sub, email: KAUF.mail });
  if (tenantId !== KAUF.tenant)
    throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${KAUF.tenant}`);
  if (laufendesAbo) {
    await store.setTenantSubscription(KAUF.tenant, {
      zustand: "aktiv",
      subscriptionId: laufendesAbo.id,
      planSlug: "starter",
    });
    await accounts.setStatus(KAUF.tenant, "active");
  }
  return accounts;
}

async function sitzungsCookie(runner) {
  const sitzung = await webAuth
    .makeSessions(runner)
    .create({ sub: KAUF.sub, tenantId: KAUF.tenant, ttlSeconds: SITZUNG_DAUER_S });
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
  return {
    plaene,
    plane: async (name, intervallMs, lauf) => void plaene.set(name, { intervallMs, ...lauf }),
  };
}

async function hermesStarten(
  t,
  { store, runner },
  { aenderungen, zeitplan, provisioniert, alarme = [], stoerungen = [] },
) {
  const app = express();
  installGlobalMiddleware({ app, config });
  const stripeKunden = stripeKundenWarteschlange(makeMemoryQueue);
  const { zeitplaeneAnmelden, verarbeiteStripeKunde } = await wireWebLogin({
    sendeAlarm: (alarm) => {
      alarme.push(alarm);
      return sendBootstrapAlertSms(alarm);
    },
    app,
    config,
    store,
    audit: () => {},
    provision: async (tenant) => {
      provisioniert.push(tenant);
      return { ok: true, wert: { reason: "queued" } };
    },
    createPortalRunner: () => beobachteterRunner(runner, aenderungen, stoerungen),
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan,
    reiheStripeKundeEin: stripeKunden.reiheStripeKundeEin,
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((zu) => server.close(zu)));
  const basis = `http://${LOKAL}:${server.address().port}`;
  const sende = async (ereignis) => {
    const antwort = await signiertSenden(basis, ereignis);
    await stripeKunden.arbeiteAb(verarbeiteStripeKunde);
    return antwort;
  };
  return { basis, sende, zeitplaeneAnmelden, arbeiteEingereihteAb: () => stripeKunden.arbeiteAb(verarbeiteStripeKunde) };
}

async function signiertSenden(basis, ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(jetztMs() / MS_PER_S);
  const mac = crypto
    .createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS)
    .update(`${zeit}.${rumpf}`)
    .digest("hex");
  const ziel = new URL(`${basis}${WEBHOOK_PFAD}`);
  const kopf = {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(rumpf),
    "Stripe-Signature": `t=${zeit},v1=${mac}`,
  };
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist(
      {
        hostname: ziel.hostname,
        port: ziel.port,
        path: ziel.pathname,
        method: "POST",
        headers: kopf,
      },
      (antwort) => {
        antwort.resume();
        antwort.on("end", () => fertig({ status: antwort.statusCode }));
      },
    );
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

function instanzSteuerung(t, hermes, zeitplan) {
  let angemeldet = null;
  const anmelden = async () => {
    angemeldet ??= hermes.zeitplaeneAnmelden();
    await angemeldet;
  };
  const lauf = async (name) => {
    await anmelden();
    const plan = zeitplan.plaene.get(name);
    assert.ok(
      plan,
      `der Zeitplan ${name} ist angemeldet; angemeldet sind: ${[...zeitplan.plaene.keys()].join(", ")}`,
    );
    await plan.lauf();
  };
  return {
    basis: hermes.basis,
    anmelden,
    lauf,
    sende: hermes.sende,
    holeOffeneKundenNach: async () => {
      await lauf("stripe-offen");
      await hermes.arbeiteEingereihteAb();
    },
  };
}

async function zweiteInstanzStarten(t, pg, { aenderungen, provisioniert }) {
  const store = makePgStoreMitSperre(pg.runner);
  await store.init();
  const zeitplan = aufzeichnenderZeitplan();
  const hermes = await hermesStarten(
    t,
    { store, runner: pg.runner },
    { aenderungen, zeitplan, provisioniert },
  );
  return instanzSteuerung(t, hermes, zeitplan);
}

function stripeMeldet(anbieter, neueAbos) {
  anbieter.abos.splice(0, anbieter.abos.length, ...neueAbos);
  for (const abo of neueAbos) anbieter.ereignisse.push(aboGeaendert(abo));
}

async function kehreZurueck(basis, cookie, plan = "starter") {
  const antwort = await request(
    "GET",
    `${basis}${RUECKKEHR_PFAD}?session_id=cs_vertrag_kauf&plan=${plan}`,
    { cookie },
  );
  return { status: antwort.status, ziel: antwort.location };
}

function mailversandAbschalten() {
  const vorher = { brevoApiKey: config.mail.brevoApiKey, smtpHost: config.mail.smtpHost };
  Object.assign(config.mail, { brevoApiKey: "", smtpHost: "" });
  return () => Object.assign(config.mail, vorher);
}

async function kontoAdresseEntfernen(db) {
  const { rows } = await db.query(
    "SELECT sub, email, tenant_id, role FROM account WHERE tenant_id = $1",
    [KAUF.tenant],
  );
  assert.ok(rows.length > 0, "Testaufbau: der Mandant hat ein Konto");
  await db.query("DELETE FROM account WHERE tenant_id = $1", [KAUF.tenant]);
  return async () => {
    for (const { sub, email, tenant_id: tenant, role } of rows) {
      await db.query("INSERT INTO account (sub, email, tenant_id, role) VALUES ($1, $2, $3, $4)", [
        sub,
        email,
        tenant,
        role,
      ]);
    }
  };
}

export async function mitHermes(
  t,
  { abos, laufendesAbo = null, zweiteInstanz = false, ohneMailversand = false },
  ablauf,
) {
  await laden();
  const mailversandZurueck = ohneMailversand ? mailversandAbschalten() : () => {};
  try {
    await mitHermesUndMailversand(t, { abos, laufendesAbo, zweiteInstanz }, ablauf);
  } finally {
    mailversandZurueck();
  }
}

async function mitHermesUndMailversand(t, { abos, laufendesAbo, zweiteInstanz }, ablauf) {
  const aenderungen = new EventEmitter();
  const anbieter = anbieterAttrappe(abos, aenderungen);
  await withStripeStub(anbieter.fetch, async () => {
    const pg = await makePgTestStore();
    const accounts = await kundeOhneAboAnlegen(pg, laufendesAbo);
    const { speicher, zustand: absturz } = speicherMitAbsturz(pg.store);
    const zeitplan = aufzeichnenderZeitplan();
    const provisioniert = [];
    const alarme = [];
    const stoerungen = [];
    const erste = instanzSteuerung(
      t,
      await hermesStarten(
        t,
        { store: speicher, runner: pg.runner },
        { aenderungen, zeitplan, provisioniert, alarme, stoerungen },
      ),
      zeitplan,
    );
    const zweite = zweiteInstanz
      ? await zweiteInstanzStarten(t, pg, { aenderungen, provisioniert })
      : null;
    const zeilen = async () => (await pg.db.query(ZEILEN_SQL, [KAUF.tenant])).rows;
    const freigegebeneVersendet = () =>
      warteBis(t, { quellen: [aenderungen] }, async () =>
        (await zeilen()).every(
          (zeile) =>
            zeile.freigegeben_at === null || zeile.versendet_at !== null || zeile.entfallen_at != null,
        ),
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
      alarme,
      erste,
      anmelden: () => erste.anmelden(),
      schreibenScheitertEinmal: (muster) => void stoerungen.push({ muster }),
      vorDemBefehlEinmal: (muster, vorher) => void stoerungen.push({ muster, vorher }),
      kontoAdresseEntfernen: () => kontoAdresseEntfernen(pg.db),
      zweite,
      sende: erste.sende,
      holeOffeneKundenNach: erste.holeOffeneKundenNach,
      kundenmailLauf,
      kundenmailLaufOhneWarten: (instanz = erste) => instanz.lauf("kundenmail"),
      warteBisGilt: (bedingung) => warteBis(t, { quellen: [aenderungen] }, bedingung),
      brevoLehntNaechsteAb: (anzahl = 1) => {
        anbieter.brevoAblehnen.splice(
          0,
          anbieter.brevoAblehnen.length,
          ...Array.from({ length: anzahl }, () => true),
        );
      },
      kontoadresseAendern: (adresse) =>
        accounts.upsertOnFirstLogin({ sub: KAUF.sub, email: adresse }),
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
    await Promise.allSettled([pg.store.schreibvorgaengeAbwarten()]);
  });
}
