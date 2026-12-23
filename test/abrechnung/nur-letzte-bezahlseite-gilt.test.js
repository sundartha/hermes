import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { ANTWORTFRIST_MS } from "../gemeinsam/antwortfrist.mjs";
import {
  STRIPE_ABGLEICH_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";

const KUNDE_SUB = "letzte-bezahlseite";
const STRIPE_KUNDE = "cus_letzte_bezahlseite";
const MANDANT = `t_${KUNDE_SUB}`;
const KUNDE_A = { sub: KUNDE_SUB, stripeKunde: STRIPE_KUNDE, email: "kunde@letzte-bezahlseite.invalid" };
const KUNDE_B = { sub: "zweiter-kunde-bezahlseite", stripeKunde: "cus_zweiter_kunde", email: "zweiter@letzte-bezahlseite.invalid" };
const ZWEITER_KUNDE_SUB = "letzte-bezahlseite-zweiter";
const ZWEITER_STRIPE_KUNDE = "cus_letzte_bezahlseite_zweiter";
const FREMDER_STRIPE_KUNDE = "cus_fremder_kunde";
const STRIPE_BASIS = "https://stripe.letzte-bezahlseite.invalid";
const STARTER_PREIS = "price_starter_letzte";
const BUSINESS_PREIS = "price_business_letzte";
const SITZUNGEN = "/v1/checkout/sessions";
const PORTAL_ADRESSE = "https://billing.stripe.test/p/letzte-bezahlseite";
const SETUP_CHECKOUT = "/api/self-service/billing/setup-checkout";
const LOKAL = "127.0.0.1";
const SITZUNG_TTL_S = 3600;
const STRIPE_DENKT_MS = 30;
const STRIPE_GIBT_AUF_MS = ANTWORTFRIST_MS - 1_000;
const ANDERER_KUNDE_WARTET_HOECHSTENS_MS = 3_000;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const NUMMER_EINGEREIHT = { ok: true, wert: { reason: "queued" } };
const ABRECHNUNG_NICHT_ERREICHBAR = { error: "billing_unavailable" };

const [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { oeffneFassadeAufPglite }, { sendBootstrapAlertSms }] =
  await importNachUmgebung(
    { VOICE_TARIFF_DEFAULT_CENTS: "6" },
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../../src/app.js"),
    () => import("../../src/web-auth.js"),
    () => import("../pg-helpers.js"),
    () => import("../../src/anrufe/eingang.ts"),
  );
Object.assign(config.billing, {
  paymentCurrency: "eur",
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL,
  stripeApiBase: STRIPE_BASIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: BUSINESS_PREIS,
  stripeNumberSetupPriceId: "price_einrichtung_letzte",
  stripeCustomerRetryDelayMs: 0,
});
Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
config.auth.sessionSecret = WEB_SITZUNGS_GEHEIMNIS;
config.server.publicUrl = "https://hermes.letzte-bezahlseite.invalid";

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

const stripeFehler = (status, code) =>
  Response.json({ error: { type: "invalid_request_error", code, message: code } }, { status });

function stripeAttrappe() {
  const sitzungen = new Map();
  const verlauf = [];
  const stoerung = { auflisten: null, ungueltigMachen: null, lesen: null };
  let laufnummer = 0;

  function sitzungAnlegen({ kunde, preis, status = "open" }) {
    laufnummer += 1;
    const id = `cs_letzte_${laufnummer}`;
    const sitzung = { id, object: "checkout.session", customer: kunde, preis, status, url: `https://checkout.stripe.test/c/${id}` };
    sitzungen.set(id, sitzung);
    return sitzung;
  }

  function auflisten(adresse) {
    const kunde = adresse.searchParams.get("customer");
    const status = adresse.searchParams.get("status");
    verlauf.push({ vorgang: "auflisten", kunde });
    const liste = () => offeneListe(kunde, status);
    if (stoerung.auflisten) return stoerung.auflisten({ kunde, liste });
    return liste();
  }

  function offeneListe(kunde, status) {
    const treffer = [...sitzungen.values()].filter(
      (sitzung) => (!kunde || sitzung.customer === kunde) && (!status || sitzung.status === status),
    );
    return Response.json({ object: "list", data: treffer, has_more: false, url: SITZUNGEN });
  }

  function ungueltigMachen(id) {
    verlauf.push({ vorgang: "ungueltig", sitzung: id });
    if (stoerung.ungueltigMachen) return stoerung.ungueltigMachen();
    const sitzung = sitzungen.get(id);
    if (!sitzung) return stripeFehler(HTTP_NOT_FOUND, "resource_missing");
    if (sitzung.status !== "open") return stripeFehler(HTTP_BAD_REQUEST, "checkout_session_not_open");
    sitzung.status = "expired";
    return Response.json(sitzung);
  }

  function lesen(id) {
    verlauf.push({ vorgang: "lesen", sitzung: id });
    if (stoerung.lesen) return stoerung.lesen();
    const sitzung = sitzungen.get(id);
    if (!sitzung) return stripeFehler(HTTP_NOT_FOUND, "resource_missing");
    return Response.json(sitzung);
  }

  function portalOeffnen(koerper) {
    verlauf.push({ vorgang: "portal", kunde: koerper.get("customer") });
    return Response.json({ id: "bps_letzte", object: "billing_portal.session", customer: koerper.get("customer"), url: PORTAL_ADRESSE });
  }

  const schonBeantwortet = new Map();

  function anlegen(koerper, schluessel) {
    if (schluessel && schonBeantwortet.has(schluessel)) return Response.json(schonBeantwortet.get(schluessel));
    const sitzung = sitzungAnlegen({ kunde: koerper.get("customer"), preis: koerper.get("line_items[0][price]") });
    verlauf.push({ vorgang: "anlegen", sitzung: sitzung.id, preis: sitzung.preis });
    if (schluessel) schonBeantwortet.set(schluessel, { ...sitzung });
    return Response.json(sitzung);
  }

  const koerperVon = (init) => new URLSearchParams(String(init.body));
  const WEGE = [
    ["GET", /^\/v1\/checkout\/sessions$/, (adresse) => auflisten(adresse)],
    ["POST", /^\/v1\/checkout\/sessions$/, (_adresse, init) =>
      anlegen(koerperVon(init), new Headers(init.headers).get("idempotency-key"))],
    ["GET", /^\/v1\/checkout\/sessions\/([^/]+)$/, (_adresse, _init, id) => lesen(id)],
    ["POST", /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/, (_adresse, _init, id) => ungueltigMachen(id)],
    ["POST", /^\/v1\/billing_portal\/sessions$/, (_adresse, init) => portalOeffnen(koerperVon(init))],
  ];

  async function fetchAttrappe(ziel, init = {}) {
    const adresse = new URL(String(ziel));
    if (adresse.origin !== STRIPE_BASIS) return Response.json({});
    await verstrichen(STRIPE_DENKT_MS);
    const methode = init.method ?? "GET";
    for (const [wegMethode, muster, antwort] of WEGE) {
      const treffer = methode === wegMethode && adresse.pathname.match(muster);
      if (treffer) return antwort(adresse, init, treffer[1] && decodeURIComponent(treffer[1]));
    }
    return stripeFehler(HTTP_NOT_FOUND, `unerwartet ${methode} ${adresse.pathname}`);
  }

  return {
    fetchAttrappe,
    verlauf,
    stoere: (vorgang, antwort) => {
      stoerung[vorgang] = antwort;
    },
    bezahlt: (id) => {
      sitzungen.get(id).status = "complete";
    },
    abgelaufen: (id) => {
      sitzungen.get(id).status = "expired";
    },
    sitzungAnlegen,
    sitzung: (id) => sitzungen.get(id),
    offeneVon: (kunde) => [...sitzungen.values()].filter((s) => s.customer === kunde && s.status === "open"),
    angelegt: () => verlauf.filter((schritt) => schritt.vorgang === "anlegen"),
  };
}

function runnerAuf(db) {
  return {
    withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
  };
}

async function kundeAnmelden(db, runner, { sub, stripeKunde, email = `${sub}@letzte-bezahlseite.invalid` }) {
  const mandant = `t_${sub}`;
  await db.query(
    `INSERT INTO tenant (id, status, idp_subject, owner_name, first_name, country, timezone, stripe_customer_id)
     VALUES ($1, 'suspended', $2, 'Kunde Letzte', 'Kunde', 'DE', 'Europe/Berlin', $3)`,
    [mandant, sub, stripeKunde],
  );
  const { tenantId } = await webAuth.makeAccounts(runner).upsertOnFirstLogin({ sub, email });
  if (tenantId !== mandant) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${mandant}`);
  const { id } = await webAuth.makeSessions(runner).create({ sub, tenantId, ttlSeconds: SITZUNG_TTL_S });
  return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(id, WEB_SITZUNGS_GEHEIMNIS))}`;
}

const protokoll = [];

async function hermesStarten() {
  const { speicher, db } = await oeffneFassadeAufPglite();
  assert.ok(speicher.stripeEreignisRegister, "Testaufbau: der Speicher wie im Betrieb bringt das Register mit");
  const runner = runnerAuf(db);
  const cookie = await kundeAnmelden(db, runner, KUNDE_A);
  const cookieB = await kundeAnmelden(db, runner, KUNDE_B);
  const cookieZweiterKunde = await kundeAnmelden(db, runner, { sub: ZWEITER_KUNDE_SUB, stripeKunde: ZWEITER_STRIPE_KUNDE });
  const app = express();
  installGlobalMiddleware({ app, config });
  await wireWebLogin({
    sendeAlarm: sendBootstrapAlertSms,
    app,
    config,
    store: speicher,
    audit: (ereignis, _req, angaben) => protokoll.push({ ereignis, angaben }),
    provision: async () => NUMMER_EINGEREIHT,
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  return {
    db,
    cookie,
    cookieB,
    cookieZweiterKunde,
    basis: `http://${LOKAL}:${server.address().port}`,
    schliessen: () => new Promise((zu) => server.close(zu)),
  };
}

const hermes = await hermesStarten();
after(() => hermes.schliessen());

async function mitStripe(ablauf) {
  const stripe = stripeAttrappe();
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = stripe.fetchAttrappe;
  try {
    return await ablauf(stripe);
  } finally {
    globalThis.fetch = echtesFetch;
    protokoll.length = 0;
    await hermes.db.query("DELETE FROM stripe_ereignis_register");
  }
}

async function bezahlfensterOeffnen(plan, cookie = hermes.cookie) {
  const antwort = await request("POST", `${hermes.basis}${SETUP_CHECKOUT}`, {
    cookie,
    body: { plan, sprache: "de" },
  });
  return { status: antwort.status, koerper: JSON.parse(antwort.body) };
}

const stripeAntwortetNicht = () => Promise.reject(new DOMException("Die Frist ist abgelaufen", "TimeoutError"));
const stripeStoerung = () => stripeFehler(HTTP_SERVER_ERROR, "api_error");

test("Kunde ohne offenes Bezahlfenster öffnet Starter: 200 mit der Adresse der neuen Stripe-Sitzung, nichts wird ungültig gemacht", async () => {
  await mitStripe(async (stripe) => {
    const antwort = await bezahlfensterOeffnen("starter");
    const [neu] = stripe.angelegt();
    assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.koerper));
    assert.deepEqual(antwort.koerper, { url: stripe.sitzung(neu.sitzung).url });
    assert.equal(neu.preis, STARTER_PREIS);
    assert.deepEqual(stripe.verlauf.filter((schritt) => schritt.vorgang === "ungueltig"), []);
  });
});

test("Kunde öffnet erst Starter, dann Business: die Starter-Sitzung ist bei Stripe ungültig, bevor die Business-Sitzung entsteht, und er bekommt deren Adresse", async () => {
  await mitStripe(async (stripe) => {
    await bezahlfensterOeffnen("starter");
    const [starter] = stripe.angelegt();

    const antwort = await bezahlfensterOeffnen("business");
    const business = stripe.angelegt()[1];
    assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.koerper));
    assert.ok(business, "für Business entsteht eine neue Sitzung bei Stripe");
    assert.equal(business.preis, BUSINESS_PREIS);
    assert.deepEqual(antwort.koerper, { url: stripe.sitzung(business.sitzung).url });
    assert.equal(stripe.sitzung(starter.sitzung).status, "expired", "das Starter-Fenster lässt sich nicht mehr bezahlen");
    const ungueltigBei = stripe.verlauf.findIndex((s) => s.vorgang === "ungueltig" && s.sitzung === starter.sitzung);
    const anlegenBei = stripe.verlauf.findIndex((s) => s.vorgang === "anlegen" && s.sitzung === business.sitzung);
    assert.ok(
      ungueltigBei !== -1 && ungueltigBei < anlegenBei,
      `Stripe macht Starter ungültig, bevor Business angelegt wird: ${JSON.stringify(stripe.verlauf)}`,
    );
  });
});

test("Kunde öffnet Starter, Business und wieder Starter: er bekommt eine neue, bezahlbare Starter-Sitzung, und bei Stripe ist nur sie offen", async () => {
  await mitStripe(async (stripe) => {
    await bezahlfensterOeffnen("starter");
    await bezahlfensterOeffnen("business");
    const [ersteStarter, business] = stripe.angelegt();

    const antwort = await bezahlfensterOeffnen("starter");
    const zweiteStarter = stripe.angelegt()[2];
    assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.koerper));
    assert.ok(zweiteStarter, "für den zweiten Starter-Versuch entsteht eine neue Sitzung");
    assert.notEqual(zweiteStarter.sitzung, ersteStarter.sitzung, "nicht die alte, schon ungültige Starter-Sitzung");
    assert.deepEqual(antwort.koerper, { url: stripe.sitzung(zweiteStarter.sitzung).url });
    assert.equal(stripe.sitzung(business.sitzung).status, "expired", "das Business-Fenster lässt sich nicht mehr bezahlen");
    assert.deepEqual(
      stripe.offeneVon(STRIPE_KUNDE).map((sitzung) => sitzung.id),
      [zweiteStarter.sitzung],
      "nur das zuletzt geöffnete Fenster ist bezahlbar",
    );
  });
});

test("Doppelklick: zwei gleichzeitige Anfragen für denselben Tarif lassen bei Stripe höchstens eine offene Sitzung", async () => {
  await mitStripe(async (stripe) => {
    const antworten = await Promise.all([bezahlfensterOeffnen("starter"), bezahlfensterOeffnen("starter")]);
    for (const antwort of antworten) assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.koerper));
    assert.ok(
      stripe.offeneVon(STRIPE_KUNDE).length <= 1,
      `höchstens ein bezahlbares Fenster: ${JSON.stringify(stripe.offeneVon(STRIPE_KUNDE))}`,
    );
  });
});

test("zwei gleichzeitige Fenster mit verschiedenen Tarifen lassen bei Stripe höchstens eine offene Sitzung", async () => {
  await mitStripe(async (stripe) => {
    const antworten = await Promise.all([bezahlfensterOeffnen("starter"), bezahlfensterOeffnen("business")]);
    for (const antwort of antworten) assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.koerper));
    assert.ok(
      stripe.offeneVon(STRIPE_KUNDE).length <= 1,
      `höchstens ein bezahlbares Fenster: ${JSON.stringify(stripe.offeneVon(STRIPE_KUNDE))}`,
    );
  });
});

const STRIPE_SCHEITERT = [
  ["antwortet Stripe beim Auflisten der offenen Fenster nicht", "auflisten", stripeAntwortetNicht],
  ["meldet Stripe beim Auflisten der offenen Fenster einen Fehler", "auflisten", stripeStoerung],
  ["antwortet Stripe beim Ungültigmachen des alten Fensters nicht", "ungueltigMachen", stripeAntwortetNicht],
  ["meldet Stripe beim Ungültigmachen des alten Fensters einen Fehler", "ungueltigMachen", stripeStoerung],
];

for (const [fall, vorgang, stoerung] of STRIPE_SCHEITERT) {
  test(`${fall}: der Kunde bekommt 502 billing_unavailable und kein zweites Fenster`, async () => {
    await mitStripe(async (stripe) => {
      const alt = stripe.sitzungAnlegen({ kunde: STRIPE_KUNDE, preis: STARTER_PREIS });
      stripe.stoere(vorgang, stoerung);

      const antwort = await bezahlfensterOeffnen("business");
      assert.deepEqual(
        { status: antwort.status, koerper: antwort.koerper },
        { status: HTTP_BAD_GATEWAY, koerper: ABRECHNUNG_NICHT_ERREICHBAR },
      );
      assert.deepEqual(stripe.angelegt(), [], "Hermes legt keine neue Sitzung an");
      assert.equal(stripe.sitzung(alt.id).status, "open", "es bleibt beim einen alten Fenster");
    });
  });
}

test("ist das alte Fenster inzwischen bezahlt und lehnt Stripe das Ungültigmachen ab, landet der Kunde wie bei laufendem Abo im Kundenportal, und es entsteht keine neue Sitzung", async () => {
  await mitStripe(async (stripe) => {
    const alt = stripe.sitzungAnlegen({ kunde: STRIPE_KUNDE, preis: STARTER_PREIS });
    stripe.stoere("ungueltigMachen", () => {
      stripe.bezahlt(alt.id);
      return stripeFehler(HTTP_BAD_REQUEST, "checkout_session_not_open");
    });

    const antwort = await bezahlfensterOeffnen("business");
    assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.koerper));
    assert.deepEqual(antwort.koerper, { url: PORTAL_ADRESSE }, "der Kunde bekommt die Adresse des Kundenportals");
    assert.deepEqual(stripe.angelegt(), [], "kein zweites Abo-Fenster neben dem bezahlten");
    assert.deepEqual(
      stripe.verlauf.filter((s) => s.vorgang === "portal").map((s) => s.kunde),
      [STRIPE_KUNDE],
      "das Kundenportal gehört dem eigenen Stripe-Kunden",
    );
    assert.deepEqual(
      protokoll.filter((eintrag) => eintrag.ereignis === "self_service_setup_checkout").map((eintrag) => eintrag.angaben),
      [`tenant=${MANDANT} plan=business mode=portal`],
      "das Audit hält fest, dass der Kunde ins Portal geschickt wurde",
    );
  });
});

test("ist das alte Fenster inzwischen schon abgelaufen und lehnt Stripe das Ungültigmachen deshalb ab, bekommt der Kunde eine neue Sitzung, und nur sie ist offen", async () => {
  await mitStripe(async (stripe) => {
    const alt = stripe.sitzungAnlegen({ kunde: STRIPE_KUNDE, preis: STARTER_PREIS });
    stripe.stoere("ungueltigMachen", () => {
      stripe.abgelaufen(alt.id);
      return stripeFehler(HTTP_BAD_REQUEST, "checkout_session_not_open");
    });

    const antwort = await bezahlfensterOeffnen("business");
    const [neu] = stripe.angelegt();
    assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.koerper));
    assert.ok(neu, "für Business entsteht eine neue Sitzung bei Stripe");
    assert.equal(neu.preis, BUSINESS_PREIS);
    assert.deepEqual(antwort.koerper, { url: stripe.sitzung(neu.sitzung).url });
    assert.deepEqual(
      stripe.offeneVon(STRIPE_KUNDE).map((sitzung) => sitzung.id),
      [neu.sitzung],
      "nur das zuletzt geöffnete Fenster ist bezahlbar",
    );
    assert.deepEqual(stripe.verlauf.filter((s) => s.vorgang === "portal"), [], "kein Umweg über das Kundenportal");
  });
});

const ZUSTAND_UNKLAR = [
  [
    "Ungültigmachen scheitert und das alte Fenster ist weiter offen",
    { ungueltigMachen: stripeStoerung },
  ],
  [
    "Ungültigmachen scheitert und Stripe meldet beim Lesen des alten Fensters einen Fehler",
    { ungueltigMachen: stripeStoerung, lesen: stripeStoerung },
  ],
  [
    "Ungültigmachen scheitert und Stripe antwortet beim Lesen des alten Fensters nicht",
    { ungueltigMachen: stripeStoerung, lesen: stripeAntwortetNicht },
  ],
  [
    "Stripe lehnt das Ungültigmachen ab und antwortet beim Lesen des alten Fensters nicht",
    { ungueltigMachen: () => stripeFehler(HTTP_BAD_REQUEST, "checkout_session_not_open"), lesen: stripeAntwortetNicht },
  ],
];

for (const [fall, stoerungen] of ZUSTAND_UNKLAR) {
  test(`${fall}: der Kunde bekommt 502 billing_unavailable, kein zweites Fenster und kein Kundenportal`, async () => {
    await mitStripe(async (stripe) => {
      const alt = stripe.sitzungAnlegen({ kunde: STRIPE_KUNDE, preis: STARTER_PREIS });
      for (const [vorgang, stoerung] of Object.entries(stoerungen)) stripe.stoere(vorgang, stoerung);

      const antwort = await bezahlfensterOeffnen("business");
      assert.deepEqual(
        { status: antwort.status, koerper: antwort.koerper },
        { status: HTTP_BAD_GATEWAY, koerper: ABRECHNUNG_NICHT_ERREICHBAR },
      );
      assert.deepEqual(stripe.angelegt(), [], "Hermes legt keine neue Sitzung an");
      assert.deepEqual(stripe.verlauf.filter((s) => s.vorgang === "portal"), [], "kein Kundenportal ohne bezahltes Abo");
      assert.equal(stripe.sitzung(alt.id).status, "open", "es bleibt beim einen alten Fenster");
    });
  });
}

test("offene Fenster eines anderen Stripe-Kunden bleiben unberührt, und Hermes fragt bei Stripe nur nach dem eigenen Kunden", async () => {
  await mitStripe(async (stripe) => {
    const fremd = stripe.sitzungAnlegen({ kunde: FREMDER_STRIPE_KUNDE, preis: BUSINESS_PREIS });

    await bezahlfensterOeffnen("starter");
    await bezahlfensterOeffnen("business");
    assert.equal(stripe.sitzung(fremd.id).status, "open", "das Fenster des anderen Kunden bleibt bezahlbar");
    assert.deepEqual(
      stripe.verlauf.filter((s) => s.vorgang === "ungueltig" && s.sitzung === fremd.id),
      [],
      "Hermes macht keine Sitzung des anderen Kunden ungültig",
    );
    const abfragen = stripe.verlauf.filter((s) => s.vorgang === "auflisten");
    assert.ok(abfragen.length > 0, "Hermes fragt Stripe nach offenen Fenstern");
    assert.deepEqual(
      [...new Set(abfragen.map((s) => s.kunde))],
      [STRIPE_KUNDE],
      "Hermes listet nur die Sitzungen des eigenen Stripe-Kunden",
    );
  });
});

function zusage() {
  let erfuellen;
  const versprochen = new Promise((weiter) => {
    erfuellen = weiter;
  });
  return { versprochen, erfuellen };
}

function bisAbgebrochen(signal) {
  return new Promise((_, scheitern) => signal.addEventListener("abort", () => scheitern(signal.reason), { once: true }));
}

test("hängt Stripe beim Bezahlfenster von Kunde A, bekommt Kunde B trotzdem sofort seine eigene Sitzung, und danach auch A seine", async () => {
  await mitStripe(async (stripe) => {
    const aBeiStripe = zusage();
    const bBeiStripe = zusage();
    stripe.stoere("auflisten", async ({ kunde, liste }) => {
      if (kunde === KUNDE_B.stripeKunde) {
        bBeiStripe.erfuellen();
        return liste();
      }
      aBeiStripe.erfuellen();
      await Promise.race([bBeiStripe.versprochen, bisAbgebrochen(AbortSignal.timeout(STRIPE_GIBT_AUF_MS))]);
      return liste();
    });

    const antwortA = bezahlfensterOeffnen("starter");
    await Promise.race([aBeiStripe.versprochen, antwortA]);
    const wartetB = bezahlfensterOeffnen("starter", hermes.cookieB);
    const fertigA = await antwortA;

    const sitzungVon = (kunde) => stripe.angelegt().map((s) => stripe.sitzung(s.sitzung)).find((s) => s.customer === kunde);
    assert.equal(
      fertigA.status,
      HTTP_OK,
      `Kunde B kam nicht bei Stripe an, solange Stripe für Kunde A hing: ${JSON.stringify(fertigA.koerper)}`,
    );
    assert.deepEqual(fertigA.koerper, { url: sitzungVon(KUNDE_A.stripeKunde)?.url });
    const antwortB = await wartetB;
    assert.equal(antwortB.status, HTTP_OK, JSON.stringify(antwortB.koerper));
    assert.deepEqual(antwortB.koerper, { url: sitzungVon(KUNDE_B.stripeKunde)?.url });
    assert.notEqual(fertigA.koerper.url, antwortB.koerper.url, "jeder Kunde bekommt seine eigene Sitzung");
  });
});

function haengendeAuflistung(stripe) {
  const angekommen = Promise.withResolvers();
  const freigabe = Promise.withResolvers();
  stripe.stoere("auflisten", async () => {
    stripe.stoere("auflisten", null);
    angekommen.resolve();
    await freigabe.promise;
    return Response.json({ object: "list", data: [], has_more: false, url: SITZUNGEN });
  });
  return { angekommen: angekommen.promise, freigeben: freigabe.resolve };
}

test("hängt Stripe beim Bezahlfenster eines Kunden, bekommt ein anderer Kunde seines trotzdem sofort, und der erste bekommt seines, sobald Stripe antwortet", async () => {
  await mitStripe(async (stripe) => {
    const auflistung = haengendeAuflistung(stripe);
    const ersterKunde = bezahlfensterOeffnen("starter");
    await Promise.race([auflistung.angekommen, ersterKunde]);

    const zweiterKunde = bezahlfensterOeffnen("starter", hermes.cookieZweiterKunde);
    const waehrendErsterWartet = await Promise.race([
      zweiterKunde,
      verstrichen(ANDERER_KUNDE_WARTET_HOECHSTENS_MS).then(() => "keine Antwort"),
    ]).finally(auflistung.freigeben);
    const offenBeimErsten = stripe.offeneVon(STRIPE_KUNDE);
    const [antwortErster] = await Promise.all([ersterKunde, zweiterKunde]);

    const [fensterZweiter] = stripe.offeneVon(ZWEITER_STRIPE_KUNDE);
    assert.deepEqual(
      waehrendErsterWartet,
      { status: HTTP_OK, koerper: { url: fensterZweiter?.url } },
      "der zweite Kunde bekommt sein eigenes Fenster, während der erste noch auf Stripe wartet",
    );
    assert.deepEqual(offenBeimErsten, [], "der erste Kunde wartete zu diesem Zeitpunkt noch");
    const [fensterErster] = stripe.offeneVon(STRIPE_KUNDE);
    assert.deepEqual(antwortErster, { status: HTTP_OK, koerper: { url: fensterErster?.url } });
  });
});
