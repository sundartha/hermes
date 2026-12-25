import assert from "node:assert/strict";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const SESSION_GEHEIMNIS = webLoginBasisKonfiguration("").auth.sessionSecret;
const SUB = "sub-eigene-kasse";
export const TENANT = "t_sub-eigene-kasse";
const WORKOS_BASIS = "https://api.workos.test";
const PERIODENBEGINN = 1767225600;
const PERIODENENDE = 1893456000;
const SITZUNG_TTL_S = 3600;
const PORTAL_URL = "https://billing.stripe.test/p/session/eigene-kasse";
const ZAHLUNGSSTATUS = "/api/self-service/billing/status";
const KAUF_COOKIE = "__Host-kauf";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;

export const EMAIL = "eigene-kasse@kunde.de";
export const CUSTOMER = "cus_eigene_kasse";
export const NEUER_CUSTOMER = "cus_eigene_kasse_neu";
export const FREMDER_CUSTOMER = "cus_fremder_kunde";
export const ALTES_ABO = "sub_eigene_kasse_alt";
export const PUBLIC_URL = "https://hermes.eigene-kasse.test";
export const PREIS = Object.freeze({ starter: "price_starter_eigene_kasse", business: "price_business_eigene_kasse" });
export const EINRICHTUNG_PREIS = "price_einrichtung_eigene_kasse";
export const VEROEFFENTLICHBARER_SCHLUESSEL = "pk_test_eigene_kasse_oeffentlich";
export const SITZUNGEN_PFAD = "/v1/checkout/sessions";
export const ABOS_PFAD = "/v1/subscriptions";
export const STRIPE_METADATEN_HOECHSTLAENGE = 500;
export const KASSE = "/api/self-service/billing/checkout-session";
export const BEREIT = "/api/self-service/billing/checkout-bereit";
export const ALTE_BEZAHLSEITE = "/api/self-service/billing/setup-checkout";

const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

export const stripeFehler = (status, code, param) =>
  Response.json({ error: { type: "invalid_request_error", code, message: code, ...(param ? { param } : {}) } }, { status });

export const stripeStoerung = () => stripeFehler(HTTP_SERVER_ERROR, "api_error");

export function stripeNichtErreichbar() {
  throw new TypeError("fetch failed");
}

function stripeAbo({ id, kunde, preis, status }) {
  return {
    id,
    object: "subscription",
    customer: kunde,
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    ended_at: status === "canceled" ? PERIODENBEGINN : null,
    default_payment_method: null,
    metadata: {},
    items: {
      object: "list",
      data: [{ id: `si_${id}`, price: { id: preis }, current_period_start: PERIODENBEGINN, current_period_end: PERIODENENDE }],
    },
  };
}

function metadatenAus(felder) {
  const paare = [...felder].map(([feld, wert]) => [feld.match(/^metadata\[(.+)\]$/)?.[1], wert]);
  return Object.fromEntries(paare.filter(([name]) => name));
}

const zuLang = (metadata) => Object.values(metadata).some((wert) => wert.length > STRIPE_METADATEN_HOECHSTLAENGE);

const liste = (data, url) => Response.json({ object: "list", data, has_more: false, url });

const nichtGefunden = () => stripeFehler(HTTP_NOT_FOUND, "resource_missing");

function sitzungsSpeicher() {
  const sitzungen = new Map();

  function anlegen({ kunde, preis, elements = true, metadata = {} }) {
    const id = `cs_eigene_kasse_${sitzungen.size + 1}`;
    const sitzung = {
      id,
      object: "checkout.session",
      customer: kunde,
      status: "open",
      subscription: null,
      metadata,
      preis,
      ui_mode: elements ? "elements" : "hosted_page",
      url: elements ? null : `https://checkout.stripe.test/c/${id}`,
      client_secret: elements ? `${id}_secret_vom_double` : null,
    };
    sitzungen.set(id, sitzung);
    return sitzung;
  }

  function aendern(id, felder) {
    const sitzung = { ...sitzungen.get(id), ...felder };
    sitzungen.set(id, sitzung);
    return sitzung;
  }

  return { anlegen, aendern, lesen: (id) => sitzungen.get(id), alle: () => [...sitzungen.values()] };
}

function sitzungsWege(speicher, vergessen) {
  function anlegen({ felder }) {
    const metadata = metadatenAus(felder);
    if (zuLang(metadata)) return stripeFehler(HTTP_BAD_REQUEST, "metadata_value_too_long");
    const elements = felder.get("ui_mode") === "elements";
    const preis = felder.get("line_items[0][price]");
    return Response.json(speicher.anlegen({ kunde: felder.get("customer"), preis, elements, metadata }));
  }

  function ungueltigMachen({ id }) {
    const sitzung = speicher.lesen(id);
    if (!sitzung) return nichtGefunden();
    if (sitzung.status !== "open") return stripeFehler(HTTP_BAD_REQUEST, "checkout_session_not_open");
    return Response.json(speicher.aendern(id, { status: "expired" }));
  }

  function festhalten({ id, felder }) {
    const sitzung = speicher.lesen(id);
    if (!sitzung) return nichtGefunden();
    const neu = metadatenAus(felder);
    if (zuLang(neu)) return stripeFehler(HTTP_BAD_REQUEST, "metadata_value_too_long");
    return Response.json(speicher.aendern(id, { metadata: { ...sitzung.metadata, ...neu } }));
  }

  function lesen({ id }) {
    const sitzung = speicher.lesen(id);
    return sitzung ? Response.json(sitzung) : nichtGefunden();
  }

  function auflisten({ adresse: { searchParams } }) {
    const status = searchParams.get("status");
    const kunde = searchParams.get("customer");
    if (vergessen.has(kunde)) return stripeFehler(HTTP_BAD_REQUEST, "resource_missing", "customer");
    return liste(speicher.alle().filter((s) => s.customer === kunde && (!status || s.status === status)), SITZUNGEN_PFAD);
  }

  return [
    ["auflisten", "GET", /^\/v1\/checkout\/sessions$/, auflisten],
    ["anlegen", "POST", /^\/v1\/checkout\/sessions$/, anlegen],
    ["ungueltigMachen", "POST", /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/, ungueltigMachen],
    ["lesen", "GET", /^\/v1\/checkout\/sessions\/([^/]+)$/, lesen],
    ["festhalten", "POST", /^\/v1\/checkout\/sessions\/([^/]+)$/, festhalten],
  ];
}

function stripeAttrappe() {
  const speicher = sitzungsSpeicher();
  const abos = [];
  const aufrufe = [];
  const stoerung = {};
  const vergessen = new Set();

  function abosAuflisten({ adresse: { searchParams } }) {
    const auchBeendete = searchParams.get("status") === "all";
    const kunde = searchParams.get("customer");
    return liste(abos.filter((abo) => abo.customer === kunde && (auchBeendete || abo.status !== "canceled")), ABOS_PFAD);
  }

  const WEGE = [
    ...sitzungsWege(speicher, vergessen),
    ["kundeAnlegen", "POST", /^\/v1\/customers$/, () => Response.json({ id: NEUER_CUSTOMER, object: "customer" })],
    ["abosLesen", "GET", /^\/v1\/subscriptions$/, abosAuflisten],
    ["portal", "POST", /^\/v1\/billing_portal\/sessions$/, () => Response.json({ id: "bps_eigene_kasse", url: PORTAL_URL, customer: CUSTOMER })],
  ];

  async function fetchAttrappe(ziel, init = {}) {
    const adresse = new URL(String(ziel));
    const methode = init.method ?? "GET";
    const felder = new URLSearchParams(String(init.body ?? ""));
    const weg = WEGE.find(([, wegMethode, muster]) => methode === wegMethode && muster.test(adresse.pathname));
    const vorgang = weg ? weg[0] : `${methode} ${adresse.pathname}`;
    aufrufe.push({ vorgang, pfad: adresse.pathname, felder, kopf: new Headers(init.headers) });
    if (!weg) return nichtGefunden();
    const [, , muster, antwort] = weg;
    const [, kennung] = adresse.pathname.match(muster);
    const id = kennung && decodeURIComponent(kennung);
    return stoerung[vorgang]?.() ?? antwort({ adresse, felder, id });
  }

  const vorgaenge = (vorgang) => aufrufe.filter((a) => a.vorgang === vorgang);
  const ersteSitzung = () => speicher.alle()[0];

  function fuehreAbo({ id = `sub_eigene_kasse_${abos.length + 1}`, kunde = CUSTOMER, preis = PREIS.starter, status = "active" } = {}) {
    const abo = stripeAbo({ id, kunde, preis, status });
    abos.push(abo);
    return abo;
  }

  return {
    aufrufe,
    fetchAttrappe,
    sitzungen: speicher.alle,
    sitzungAnlegen: speicher.anlegen,
    ersteSitzung,
    vorgaenge,
    fuehreAbo,
    angelegt: () => vorgaenge("anlegen"),
    ersteLaeuftAb: () => speicher.aendern(ersteSitzung().id, { status: "expired" }),
    ersteWirdBezahlt: (aboStatus = "active") => {
      const { id, customer, preis } = ersteSitzung();
      const abo = fuehreAbo({ kunde: customer, preis, status: aboStatus });
      speicher.aendern(id, { status: "complete", subscription: abo.id });
    },
    stoere: (vorgang, antwort) => {
      stoerung[vorgang] = antwort;
    },
    vergissAufrufe: () => aufrufe.splice(0),
    kenntKundenNichtMehr: (kunde = CUSTOMER) => vergessen.add(kunde),

    anSitzungen: () => aufrufe.filter((a) => a.pfad.startsWith(SITZUNGEN_PFAD)).map((a) => `${a.vorgang} ${a.pfad}`),
  };
}

function konfiguration({ abrechnung = {}, server = {} } = {}) {
  const basis = webLoginBasisKonfiguration(WORKOS_BASIS);
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...basis.auth, workosManagementApiKey: "" },
    server: { ...config.server, publicUrl: PUBLIC_URL, webDistDir: "", ...server },
    billing: {
      ...config.billing,
      paymentEnabled: true,
      paymentCurrency: "eur",
      stripeStarterPriceId: PREIS.starter,
      stripeBusinessPriceId: PREIS.business,
      stripeNumberSetupPriceId: EINRICHTUNG_PREIS,
      stripePublishableKey: VEROEFFENTLICHBARER_SCHLUESSEL,
      stripeCustomerRetryDelayMs: 0,
      ...abrechnung,
    },
    safety: { ...config.safety, ...basis.safety },
  };
}

function aboInKopie(zustand) {
  if (zustand === "ohne_abo") return { zustand };
  return { subscriptionId: ALTES_ABO, planSlug: "starter", currentPeriodEnd: PERIODENENDE, cancelAtPeriodEnd: false, zustand, endetAm: null };
}

export const kaufCookie = (sitzungskennung) =>
  `${KAUF_COOKIE}=${encodeURIComponent(signValue(sitzungskennung, SESSION_GEHEIMNIS))}`;

export function kasseImCookie(kauf) {
  const wert = decodeURIComponent(kauf.slice(`${KAUF_COOKIE}=`.length));
  return wert.slice(0, wert.lastIndexOf("."));
}

async function anmelden(runner) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB, email: EMAIL });
  await accounts.setStatus(TENANT, "suspended");
  const { id } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
  return { sitzungskennung: id, cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SESSION_GEHEIMNIS))}` };
}

async function starteHermes(zustand, aenderung) {
  const { store, runner } = await makePgTestStore();
  await legeMandantAn(store, TENANT, { status: "suspended", idpSubject: SUB });
  await store.setTenantStripe(TENANT, { customerId: CUSTOMER, paymentMethodId: null });
  const kopieZeigt = (neu) => store.setTenantSubscription(TENANT, aboInKopie(neu));
  await kopieZeigt(zustand);
  const audit = [];
  const app = express();
  app.use(express.json());
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(aenderung),
    store,
    audit: (event, _req, detail) => audit.push({ event, detail }),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async () => {} },
  });
  const anmeldung = await anmelden(runner);
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return {
    ...anmeldung,
    base: `http://127.0.0.1:${server.address().port}`,
    kopieZeigt,
    audit,
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

export async function mitHermes(zustand, ablauf, aenderung) {
  const stripe = stripeAttrappe();
  const hermes = await starteHermes(zustand, aenderung);
  try {
    await withStripeStub(stripe.fetchAttrappe, () => ablauf(hermes, stripe));
  } finally {
    await hermes.close();
  }
}

export async function zahlungsstatus(hermes) {
  const res = await request("GET", `${hermes.base}${ZAHLUNGSSTATUS}?sprache=de`, { cookie: hermes.cookie });
  assert.equal(res.status, HTTP_OK, res.body);
  return JSON.parse(res.body);
}

function alsJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function sende(hermes, pfad, { body, cookies = [hermes.cookie] }) {
  const res = await request("POST", `${hermes.base}${pfad}`, { cookie: cookies.filter(Boolean).join("; "), body });
  const gesetzt = (res.cookies ?? []).find((zeile) => zeile.startsWith(`${KAUF_COOKIE}=`)) ?? null;
  return { status: res.status, roh: res.body, koerper: alsJson(res.body), gesetzt, kauf: gesetzt?.split(";")[0] };
}

export const kurz = ({ status, koerper }) => ({ status, koerper });

export const oeffne = (hermes, plan = "starter", { sprache = "de", kauf } = {}) =>
  sende(hermes, KASSE, { body: { plan, sprache }, cookies: [hermes.cookie, kauf] });

export async function geoeffnet(hermes, plan, optionen) {
  const antwort = await oeffne(hermes, plan, optionen);
  assert.equal(antwort.status, HTTP_OK, `die Kasse öffnet, bevor der Kunde zugestimmt hat, antwortet aber ${antwort.status} ${antwort.roh}`);
  assert.ok(antwort.kauf, "die Kasse merkt sich die Sitzung im Cookie __Host-kauf dieses Browsers");
  return { ...antwort, kasse: antwort.koerper.kasse, zustimmung: antwort.koerper.zustimmung };
}

export const meldeBereit = (hermes, { kasse, zustimmung, kauf }, sprache = "de") =>
  sende(hermes, BEREIT, { body: { sprache, kasse, zustimmung: { fassung: zustimmung.fassung } }, cookies: [hermes.cookie, kauf] });
