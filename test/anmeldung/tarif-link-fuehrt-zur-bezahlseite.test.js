import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const WORKOS_BASIS = "https://workos.tarif-link.invalid";
const STRIPE_BASIS = "https://stripe.tarif-link.invalid";
const HERMES_ADRESSE = "https://hermes.tarif-link.invalid";
const STARTER_PREIS = "price_starter_tarif_link";
const PRO_PREIS = "price_pro_tarif_link";
const EINRICHTUNGSPREIS = "price_einrichtung_tarif_link";
const BEZAHL_ROUTE = "/api/self-service/billing/checkout";
const KUNDENBEREICH = "/app";
const EIGENES_ABO = "/app#abrechnung";
const FEHLERHINWEIS = "/app?card=error";
const LOKAL = "127.0.0.1";
const VIELE_ANMELDUNGEN = 10_000;
const HOECHSTENS_WEITERLEITUNGEN = 5;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;

const [{ config }, { wireWebLogin }, { installGlobalMiddleware }, { oeffneFassadeAufPglite }] = await importNachUmgebung(
  { VOICE_TARIFF_DEFAULT_CENTS: "6" },
  () => import("../../src/config.ts"),
  () => import("../../src/wiring/web-login.js"),
  () => import("../../src/app.js"),
  () => import("../pg-helpers.js"),
);
Object.assign(config.billing, {
  paymentCurrency: "eur",
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL,
  stripeApiBase: STRIPE_BASIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: PRO_PREIS,
  stripeNumberSetupPriceId: EINRICHTUNGSPREIS,
  stripeCustomerRetryDelayMs: 0,
});
Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
Object.assign(config.auth, {
  sessionSecret: WEB_SITZUNGS_GEHEIMNIS,
  workosApiBase: WORKOS_BASIS,
  oidcClientId: "client_tarif_link",
  oidcClientSecret: "secret_tarif_link",
  loginRateLimitPerMin: VIELE_ANMELDUNGEN,
});
Object.assign(config.server, { publicUrl: HERMES_ADRESSE, webDistDir: "website-gebaut" });
config.safety.rateLimitPerMin = VIELE_ANMELDUNGEN;

const { speicher, db } = await oeffneFassadeAufPglite();
const runner = {
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
};

async function hermesStarten(konfiguration) {
  const app = express();
  installGlobalMiddleware({ app, config: konfiguration });
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration,
    store: speicher,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: KUNDENBEREICH,
    messaging: () => ({ sendSms: async () => {} }),
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  after(() => new Promise((zu) => server.close(zu)));
  return `http://${LOKAL}:${server.address().port}`;
}

const hermes = await hermesStarten(config);

function anbieterAttrappe(nutzer) {
  const sitzungen = [];
  const portale = [];
  let stripeGestoert = false;
  let standBeimUngueltigMachen = "expired";
  const stripeFehler = (status, code) => Response.json({ error: { type: "invalid_request_error", code, message: code } }, { status });

  function sitzungAnlegen(felder) {
    const id = `cs_tarif_link_${sitzungen.length + 1}`;
    const sitzung = { id, object: "checkout.session", status: "open", url: `https://checkout.stripe.test/c/${id}`, felder };
    sitzungen.push(sitzung);
    return sitzung;
  }

  function ungueltigMachen(id) {
    const sitzung = sitzungen.find((eintrag) => eintrag.id === id);
    sitzung.status = standBeimUngueltigMachen;
    return sitzung.status === "expired" ? Response.json(sitzung) : stripeFehler(HTTP_BAD_REQUEST, "checkout_session_not_open");
  }

  const WEGE = [
    ["POST", /^\/user_management\/authenticate$/, () => Response.json({ user: nutzer })],
    ["POST", /^\/v1\/customers$/, () => Response.json({ id: `cus_neu_${nutzer.id}` })],
    ["GET", /^\/v1\/checkout\/sessions$/, () =>
      Response.json({ object: "list", data: sitzungen.filter((s) => s.status === "open"), has_more: false })],
    ["POST", /^\/v1\/checkout\/sessions$/, (felder) => Response.json(sitzungAnlegen(felder))],
    ["GET", /^\/v1\/checkout\/sessions\/([^/]+)$/, (_felder, id) => Response.json(sitzungen.find((s) => s.id === id))],
    ["POST", /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/, (_felder, id) => ungueltigMachen(id)],
    ["POST", /^\/v1\/billing_portal\/sessions$/, () => {
      portale.push(nutzer.id);
      return Response.json({ id: "bps_tarif_link", url: "https://billing.stripe.test/p/tarif-link" });
    }],
  ];

  async function fetchAttrappe(ziel, { method = "GET", body } = {}) {
    const adresse = new URL(String(ziel));
    if (stripeGestoert && adresse.origin === STRIPE_BASIS) return stripeFehler(HTTP_SERVER_ERROR, "api_error");
    for (const [wegMethode, muster, antwort] of WEGE) {
      const treffer = method === wegMethode && adresse.pathname.match(muster);
      if (treffer) return antwort(new URLSearchParams(String(body)), treffer[1]);
    }
    return stripeFehler(HTTP_NOT_FOUND, `unerwartet ${method} ${adresse.pathname}`);
  }

  return {
    sitzungen,
    portale,
    sitzungAnlegen,
    fetchAttrappe,
    faelltAus: () => (stripeGestoert = true),
    altesFensterIstSchonBezahlt: () => (standBeimUngueltigMachen = "complete"),
  };
}

function browser(basis) {
  const cookies = new Map();
  async function oeffne(pfad) {
    const cookie = [...cookies].map(([name, wert]) => `${name}=${wert}`).join("; ");
    const antwort = await request("GET", `${basis}${pfad}`, { cookie });
    for (const zeile of antwort.cookies ?? []) {
      const [name, wert] = zeile.split(";")[0].split(/=(.*)/s);
      if (/Max-Age=0\b/.test(zeile)) cookies.delete(name);
      else cookies.set(name, wert);
    }
    return antwort;
  }

  async function folge(pfad) {
    let ziel = pfad;
    for (let schritt = 0; schritt < HOECHSTENS_WEITERLEITUNGEN; schritt += 1) {
      if (!/^\/(auth|api)\//.test(ziel)) return ziel;
      const antwort = await oeffne(ziel);
      if (!antwort.location) return `Seite ohne Weiterleitung: ${antwort.status} ${antwort.body}`;
      ziel = antwort.location;
    }
    return `Weiterleitung ohne Ende, zuletzt ${ziel}`;
  }

  async function anmeldenUeber(link) {
    const start = await oeffne(link);
    assert.equal(start.status, HTTP_FOUND, `Testaufbau: ${link} leitet zur Anmeldung`);
    const anmeldeseite = new URL(start.location);
    assert.equal(anmeldeseite.origin, WORKOS_BASIS, "Testaufbau: die Anmeldung liegt bei WorkOS");
    const state = encodeURIComponent(anmeldeseite.searchParams.get("state"));
    return folge(`/auth/callback?code=code_tarif_link&state=${state}`);
  }

  return { oeffne, folge, anmeldenUeber };
}

let laufnummer = 0;

async function mitBesucher(ablauf, basis = hermes) {
  laufnummer += 1;
  const sub = `user_tarif_link_${laufnummer}`;
  const nutzer = { id: sub, email: `${sub}@tarif-link.invalid`, email_verified: true };
  const stripe = anbieterAttrappe(nutzer);
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = stripe.fetchAttrappe;
  try {
    await ablauf({ ...browser(basis), stripe, sub, email: nutzer.email });
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

async function kundeAnlegen({ sub, email }, { status = "suspended", zustand = null, abo = null } = {}) {
  const mandant = `t_${sub}`;
  await db.query(
    `INSERT INTO tenant (id, status, idp_subject, country, timezone, stripe_customer_id, stripe_subscription_id, abo_zustand)
     VALUES ($1, $2, $3, 'DE', 'Europe/Berlin', $4, $5, $6)`,
    [mandant, status, sub, `cus_${sub}`, abo, zustand],
  );
  await db.query(`INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'member')`, [sub, mandant, email]);
}

async function mitEinstellung(bereich, werte, ablauf) {
  const vorher = Object.fromEntries(Object.keys(werte).map((name) => [name, config[bereich][name]]));
  Object.assign(config[bereich], werte);
  try {
    await ablauf();
  } finally {
    Object.assign(config[bereich], vorher);
  }
}

const bestellung = ({ felder }) => ({
  tarif: felder.get("line_items[0][price]"),
  einrichtung: felder.get("line_items[1][price]"),
  seite: felder.get("locale"),
  vertrag: felder.get("subscription_data[metadata][sprache]"),
});

const TARIF_LINKS = [
  ["Starter auf Deutsch", "plan=starter&sprache=de", STARTER_PREIS, "de"],
  ["Pro auf Englisch", "plan=business&sprache=en", PRO_PREIS, "en"],
  ["Starter ohne Sprache", "plan=starter", STARTER_PREIS, "en"],
  ["Pro mit unbekannter Sprache", "plan=business&sprache=xx", PRO_PREIS, "en"],
];

for (const [fall, abfrage, tarif, sprache] of TARIF_LINKS) {
  test(`Neuer Kunde meldet sich über den Tarif-Link an (${fall}): er landet ohne weiteren Klick auf der Stripe-Seite dieses Tarifs, Sprache ${sprache}`, async () => {
    await mitBesucher(async ({ anmeldenUeber, stripe }) => {
      const ziel = await anmeldenUeber(`/auth/login?${abfrage}`);
      assert.equal(ziel, stripe.sitzungen[0]?.url ?? "die Adresse einer Bezahlseite bei Stripe");
      assert.deepEqual(
        stripe.sitzungen.map(bestellung),
        [{ tarif, einrichtung: EINRICHTUNGSPREIS, seite: sprache, vertrag: sprache }],
        "genau eine Bezahlseite, mit gewähltem Tarif, Einrichtung und Sprache",
      );
    });
  });
}

for (const zustand of ["aktiv", "zahlung_offen"]) {
  test(`Kunde mit laufendem Abo (${zustand}) meldet sich über einen Tarif-Link an: er sieht sein Abo, bei Stripe entsteht nichts`, async () => {
    await mitBesucher(async (besucher) => {
      await kundeAnlegen(besucher, { status: "active", zustand, abo: "sub_laeuft_schon" });
      assert.equal(await besucher.anmeldenUeber("/auth/login?plan=business&sprache=de"), EIGENES_ABO);
      assert.deepEqual(besucher.stripe.sitzungen, [], "keine zweite Bezahlseite");
      assert.deepEqual(besucher.stripe.portale, [], "kein Kundenportal, das niemand öffnet");
    });
  });
}

test("Hat der Kunde sein altes Bezahlfenster inzwischen bezahlt, führt der Tarif-Link zu seinem Abo und nicht zu einer zweiten Bezahlung", async () => {
  await mitBesucher(async (besucher) => {
    const { stripe } = besucher;
    await kundeAnlegen(besucher);
    const alt = stripe.sitzungAnlegen(new URLSearchParams());
    stripe.altesFensterIstSchonBezahlt();
    assert.equal(await besucher.anmeldenUeber("/auth/login?plan=starter&sprache=de"), EIGENES_ABO);
    assert.deepEqual(stripe.sitzungen.map((s) => s.id), [alt.id], "es bleibt bei der einen, bezahlten Sitzung");
    assert.deepEqual(stripe.portale, [], "kein Kundenportal, das niemand öffnet");
  });
});

const UNGUELTIGE_TARIFE = [
  "plan=gibtsnicht",
  "plan=https://boese.example",
  "plan=//boese.example",
  "plan=starter&plan=business",
  "plan=starter&plan=starter",
  "plan[]=starter",
  "plan=",
];

for (const abfrage of UNGUELTIGE_TARIFE) {
  test(`Ein ungültiger Tarif im Anmelde-Link (${abfrage}) wird ignoriert: der Kunde landet im Kundenbereich, ohne Bezahlseite`, async () => {
    await mitBesucher(async ({ anmeldenUeber, stripe }) => {
      assert.equal(await anmeldenUeber(`/auth/login?${abfrage}&sprache=de`), KUNDENBEREICH);
      assert.deepEqual(stripe.sitzungen, []);
    });
  });

  test(`Ein ungültiger Tarif direkt an der Bezahl-Route (${abfrage}) führt einen angemeldeten Kunden in den Kundenbereich, ohne Bezahlseite`, async () => {
    await mitBesucher(async ({ anmeldenUeber, folge, stripe }) => {
      await anmeldenUeber("/auth/login");
      assert.equal(await folge(`${BEZAHL_ROUTE}?${abfrage}&sprache=de`), KUNDENBEREICH);
      assert.deepEqual(stripe.sitzungen, []);
    });
  });
}

test("Antwortet Stripe mit einem Fehler, landet der Kunde nach dem Tarif-Link im Kundenbereich mit Fehlerhinweis und nicht auf rohem JSON", async () => {
  await mitBesucher(async ({ anmeldenUeber, stripe }) => {
    stripe.faelltAus();
    assert.equal(await anmeldenUeber("/auth/login?plan=starter&sprache=de"), FEHLERHINWEIS);
  });
});

const FEHLENDE_EINSTELLUNGEN = [
  ["der Preis des Tarifs", "billing", { stripeStarterPriceId: "" }],
  ["der Einrichtungspreis", "billing", { stripeNumberSetupPriceId: "" }],
  ["die öffentliche Adresse", "server", { publicUrl: "" }],
];

for (const [was, bereich, werte] of FEHLENDE_EINSTELLUNGEN) {
  test(`Fehlt ${was} in der Einstellung, landet der Kunde nach dem Tarif-Link im Kundenbereich mit Fehlerhinweis und nicht auf rohem JSON`, async () => {
    await mitEinstellung(bereich, werte, () =>
      mitBesucher(async ({ anmeldenUeber, stripe }) => {
        assert.equal(await anmeldenUeber("/auth/login?plan=starter&sprache=de"), FEHLERHINWEIS);
        assert.deepEqual(stripe.sitzungen, []);
      }),
    );
  });
}

test("Bricht der Kunde das Bezahlen bei Stripe ab, kommt er in den Kundenbereich zurück und wird nicht erneut zum Bezahlen geschickt", async () => {
  await mitBesucher(async ({ anmeldenUeber, oeffne, stripe }) => {
    await anmeldenUeber("/auth/login?plan=starter&sprache=de");
    assert.deepEqual(
      stripe.sitzungen.map(({ felder }) => felder.get("cancel_url")),
      [`${HERMES_ADRESSE}/app?card=canceled`],
      "die Abbruch-Adresse zeigt auf den Kundenbereich und nennt keinen Tarif",
    );
    const zustand = await oeffne("/api/self-service/billing/status?sprache=de");
    assert.equal(zustand.status, HTTP_OK, `der Kundenbereich lädt nach dem Abbruch: ${zustand.body}`);
    assert.equal(stripe.sitzungen.length, 1, "der Kundenbereich öffnet keine weitere Bezahlseite");
  });
});

test("Anmelden ohne Tarif führt in den Kundenbereich, ohne Bezahlseite", async () => {
  await mitBesucher(async ({ anmeldenUeber, stripe }) => {
    assert.equal(await anmeldenUeber("/auth/login"), KUNDENBEREICH);
    assert.deepEqual(stripe.sitzungen, []);
  });
});

test("Ist die Selbstbedienung abgeschaltet, führt auch ein Tarif-Link nur in den Kundenbereich", async () => {
  const ohneSelbstbedienung = await hermesStarten({ ...config, tenancy: { ...config.tenancy, selfServiceEnabled: false } });
  await mitBesucher(async ({ anmeldenUeber, stripe }) => {
    assert.equal(await anmeldenUeber("/auth/login?plan=starter&sprache=de"), KUNDENBEREICH);
    assert.deepEqual(stripe.sitzungen, []);
  }, ohneSelbstbedienung);
});

test("Wer nicht angemeldet ist, bekommt an der Bezahl-Route 401, und bei Stripe entsteht nichts", async () => {
  await mitBesucher(async ({ oeffne, stripe }) => {
    const antwort = await oeffne(`${BEZAHL_ROUTE}?plan=starter&sprache=de`);
    assert.equal(antwort.status, HTTP_UNAUTHORIZED);
    assert.deepEqual(stripe.sitzungen, []);
  });
});
