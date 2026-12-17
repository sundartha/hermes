import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgStoreMitSperre, makePgTestStore, warteBis } from "../pg-helpers.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { BREVO_ABO_MESSUNG_SCHLUESSEL, STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { PERIODE, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME } from "../../src/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { installGlobalMiddleware } from "../../src/app.js";

const SUB = "sub-kuendigung-sprache";
const TENANT = "t_sub-kuendigung-sprache";
const ACCOUNT_EMAIL = "kunde@kuendigung-sprache.invalid";
const PUBLIC_URL = "https://kuendigung-sprache.example";
const ABO = "sub_kuendigung_sprache";
const STRIPE_KUNDE = "cus_kuendigung_sprache";
const WEBHOOK_PFAD = "/webhooks/stripe";
const TEXTFASSUNG = Object.freeze({ de: "widerruf-beginn-v1-de", en: "widerruf-beginn-v1-en", ohneSprache: "widerruf-beginn-v1" });
const ABO_METADATEN = "subscription_data[metadata][";
const PLAN_SLUG = "starter";
const PLAN_NAME = "Starter";
const ALTES_PERIODENENDE = 1893456000;
const NEUES_PERIODENENDE = 1896134400;
const MS_PER_SECOND = 1000;
const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_ANBIETER_WEG = 503;
const VERMERK_AUS_ALTER_ZEIT = "2026-08-12T10:15:00.000Z";
const STRIPE_ORIGIN = "https://api.stripe.test";
const BREVO_ORIGIN = "https://api.brevo.com";
const ANBIETERZEILE_ENGLISCH = "Sundartha — provider of the phone assistant Hermes";

const BETREFF_DEUTSCH = "Bestätigung deiner Kündigung";
const BETREFF_ENGLISCH = "Confirmation of your cancellation";
const SIEZEN = /\b(Sie|Ihre|Ihrer|Ihr)\b/;

const SPRACHE_SQL = "SELECT cancellation_mail_language FROM tenant WHERE id = $1";
const VERSANDT_SQL = "SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'cancellation_mail_sent'";

const mitStripe = makeStripeStub(config, STRIPE_LESEN_SCHLUESSEL);

function konfiguration() {
  const basis = webLoginBasisKonfiguration("https://api.workos.test");
  return {
    ...basis,
    tenancy: { selfServiceEnabled: true, multiTenant: true },
    auth: { ...basis.auth, devLoginEnabled: true, workosManagementApiKey: "" },
    server: { ...basis.server, publicUrl: PUBLIC_URL },
    billing: {
      paymentEnabled: true,
      stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
      stripeStarterPriceId: "price_starter",
      stripeBusinessPriceId: "price_business",
      paymentCurrency: "eur",
      stripeCustomerRetryDelayMs: 0,
      stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
    },
    provisioning: { provisioningCountry: "DE" },
    mail: { smtpHost: "", brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL, mailFrom: "absender@example.test" },
  };
}

function wirkungsdatum(locale) {
  return new Intl.DateTimeFormat(locale, { timeZone: "Europe/Berlin", dateStyle: "medium" }).format(
    new Date(NEUES_PERIODENENDE * MS_PER_SECOND),
  );
}

function eingangEnglisch(zeitpunkt) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" }).format(
    new Date(zeitpunkt),
  );
}

function aboBeiStripe(metadatenFeld) {
  const abo = stripeAbo({ id: ABO, preis: "price_starter", ende: NEUES_PERIODENENDE, kuendigungZumEnde: true });
  return { ...abo, customer: STRIPE_KUNDE, ...metadatenFeld };
}

function metadatenDesCheckouts(koerper) {
  const metadata = {};
  for (const [feld, wert] of koerper) {
    if (feld.startsWith(ABO_METADATEN)) metadata[feld.slice(ABO_METADATEN.length, -1)] = wert;
  }
  return metadata;
}

function stripeAntwort(zustand, ziel, optionen) {
  const methode = optionen.method ?? "GET";
  if (methode === "GET" && ziel.pathname === "/v1/subscriptions") {
    return Response.json({ object: "list", data: zustand.abos, has_more: false });
  }
  if (methode === "POST" && ziel.pathname === "/v1/checkout/sessions") {
    zustand.checkouts.push(new URLSearchParams(String(optionen.body)));
    return Response.json({ id: "cs_kuendigung_sprache", url: "https://stripe.test/c/cs_kuendigung_sprache" });
  }
  return Response.json({}, { status: HTTP_NICHT_GEFUNDEN });
}

function anbieter(echtesFetch) {
  const zustand = { erreichbar: true, abos: [], checkouts: [] };
  const brevo = {
    mails: [],
    faelltAus: () => (zustand.erreichbar = false),
    istZurueck: () => (zustand.erreichbar = true),
  };
  const fetch = async (adresse, optionen = {}) => {
    const ziel = new URL(String(adresse));
    if (ziel.origin === BREVO_ORIGIN) {
      if (!zustand.erreichbar) return Response.json({}, { status: HTTP_ANBIETER_WEG });
      const koerper = JSON.parse(optionen.body);
      brevo.mails.push({ subject: koerper.subject, text: koerper.textContent });
      return Response.json({}, { status: HTTP_CREATED });
    }
    if (ziel.origin === STRIPE_ORIGIN) return stripeAntwort(zustand, ziel, optionen);
    return echtesFetch(adresse, optionen);
  };
  const stripe = { setzeAbos: (liste) => (zustand.abos = liste), checkouts: zustand.checkouts };
  return { brevo, stripe, fetch };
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

async function starte(t, { store, runner, aenderungen }) {
  const laeufe = new Map();
  const app = express();
  installGlobalMiddleware({ app, config });
  const verdrahtet = await wireWebLogin({
    app,
    config: konfiguration(),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => beobachteterRunner(runner, aenderungen),
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => laeufe.set(name, lauf) },
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  t.after(() => new Promise((zu) => server.close(zu)));
  return { ...verdrahtet, base: `http://127.0.0.1:${server.address().port}` };
}

async function anmelden(base, accounts) {
  const res = await request("POST", `${base}/auth/dev-login`, { body: { sub: SUB, email: ACCOUNT_EMAIL } });
  const cookie = (res.cookies ?? []).find((zeile) => zeile.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.ok(cookie, `Testaufbau: Anmeldung ohne Sitzung (${res.status})`);
  await accounts.setStatus(TENANT, "active");
  return cookie.split(";")[0];
}

async function signiertMelden(base) {
  const rumpf = JSON.stringify({
    id: `evt_kuendigung_sprache_${crypto.randomUUID()}`,
    type: "customer.subscription.updated",
    created: PERIODE.beginn,
    data: { object: { object: "subscription", id: ABO, customer: STRIPE_KUNDE } },
  });
  const datum = (await request("GET", `${base}/`)).headers.date;
  const zeit = Math.floor(Date.parse(datum) / MS_PER_SECOND);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const antwort = await abrufMitFrist(`${base}${WEBHOOK_PFAD}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${zeit},v1=${mac}` },
    body: rumpf,
  });
  await antwort.arrayBuffer();
  return { status: antwort.status };
}

async function mitHermes(t, lauf) {
  const { brevo, stripe, fetch } = anbieter(globalThis.fetch);
  await mitStripe(fetch, async () => {
    const { store, db, runner } = await makePgTestStore();
    const aenderungen = new EventEmitter();
    const { base, accounts, zeitplaeneAnmelden } = await starte(t, { store, runner, aenderungen });
    const cookie = await anmelden(base, accounts);
    store.setTenantStripe(TENANT, { customerId: STRIPE_KUNDE });
    const kopieMitAbo = () =>
      store.setTenantSubscription(TENANT, { subscriptionId: ABO, planSlug: PLAN_SLUG, currentPeriodEnd: ALTES_PERIODENENDE });
    kopieMitAbo();
    const nachversandMit = (anmeldenVon) => async () => {
      await anmeldenVon();
      await warteBis(t, { quellen: [aenderungen] }, async () => (await db.query(VERSANDT_SQL, [TENANT])).rows.length > 0);
    };
    await lauf({
      store,
      brevo,
      kuendigen: (metadatenFeld) => {
        stripe.setzeAbos([aboBeiStripe(metadatenFeld)]);
        return signiertMelden(base);
      },
      abschliessen: async (koerper) => {
        store.setTenantSubscription(TENANT, { subscriptionId: null, planSlug: null, currentPeriodEnd: null });
        const antwort = await request("POST", `${base}/api/self-service/billing/setup-checkout`, { cookie, body: koerper });
        assert.equal(antwort.status, HTTP_OK, `Testaufbau: Checkout gescheitert (${antwort.status} ${antwort.body})`);
        assert.equal(stripe.checkouts.length, 1, "genau eine Checkout-Session bei Stripe");
        kopieMitAbo();
        return metadatenDesCheckouts(stripe.checkouts[0]);
      },
      nachversand: nachversandMit(zeitplaeneAnmelden),
      neustart: async () => {
        await store.drainFlushes();
        const neu = makePgStoreMitSperre(runner);
        const { zustandsFunktionen } = await import("../../src/store.js");
        Object.assign(neu, zustandsFunktionen(neu));
        await neu.init();
        t.after(() => neu.drainFlushes());
        const neuVerdrahtet = await starte(t, { store: neu, runner, aenderungen });
        return { store: neu, nachversand: nachversandMit(neuVerdrahtet.zeitplaeneAnmelden) };
      },
      spracheInDatenbank: async () => {
        await store.drainFlushes();
        const { rows } = await db.query(SPRACHE_SQL, [TENANT]).catch(() => ({ rows: [{}] }));
        return rows[0]?.cancellation_mail_language;
      },
    });
  });
}

function pruefeEnglischeMail(mail) {
  assert.equal(mail.subject, BETREFF_ENGLISCH, "englische Seite oder keine gültige Angabe ergibt englischen Betreff");
  assert.ok(mail.text.includes(`Cancelled contract: ${PLAN_NAME}`), "englischer Text mit Tarifname");
  assert.ok(mail.text.includes(wirkungsdatum("en-GB")), "Wirkungsdatum im Format en-GB");
}

function pruefeDeutscheMail(mail) {
  assert.equal(mail.subject, BETREFF_DEUTSCH, "deutsche Seite ergibt deutschen Betreff in du-Form");
  assert.ok(mail.text.includes(`Gekündigter Vertrag: ${PLAN_NAME}`), "deutscher Text mit Tarifname");
  assert.ok(mail.text.includes(wirkungsdatum("de-DE")), "Wirkungsdatum im Format de-DE");
  assert.doesNotMatch(mail.text, SIEZEN, "die deutsche Mail duzt");
}

test("Kündigung im Portal, Abo auf der englischen Seite abgeschlossen: die Bestätigung kommt sofort englisch", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen }) => {
    const antwort = await kuendigen({ metadata: { sprache: "en" } });

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt sofort genau eine Bestätigung");
    pruefeEnglischeMail(brevo.mails[0]);
  });
});

test("Kündigung im Portal, Abo auf der deutschen Seite abgeschlossen: die Bestätigung kommt sofort deutsch und duzt", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen }) => {
    const antwort = await kuendigen({ metadata: { sprache: "de" } });

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt sofort genau eine Bestätigung");
    pruefeDeutscheMail(brevo.mails[0]);
  });
});

const SPRACHE_JE_METADATEN = [
  ["Sprache de", { metadata: { sprache: "de" } }, "de"],
  ["Sprache en", { metadata: { sprache: "en" } }, "en"],
  ["Sprache en, alte Textfassung -de", { metadata: { sprache: "en", widerruf_beginn_text: TEXTFASSUNG.de } }, "en"],
  ["Sprache de, alte Textfassung -en", { metadata: { sprache: "de", widerruf_beginn_text: TEXTFASSUNG.en } }, "de"],
  ["ohne Sprache, Textfassung -de (Abo von vor #7976)", { metadata: { widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["ohne Sprache, Textfassung -en", { metadata: { widerruf_beginn_text: TEXTFASSUNG.en } }, "en"],
  ["ohne Sprache, Textfassung ohne Sprachendung", { metadata: { widerruf_beginn_text: TEXTFASSUNG.ohneSprache } }, "en"],
  ["ohne Sprache und ohne Textfassung", { metadata: {} }, "en"],
  ["Sprache fr, Textfassung -de", { metadata: { sprache: "fr", widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["leere Sprache, Textfassung -de", { metadata: { sprache: "", widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["Sprache als Zahl, Textfassung -de", { metadata: { sprache: 1, widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["Sprache als Wahrheitswert, Textfassung -de", { metadata: { sprache: true, widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["Sprache fr, ohne Textfassung", { metadata: { sprache: "fr" } }, "en"],
  ["leere Sprache, ohne Textfassung", { metadata: { sprache: "" } }, "en"],
  ["Sprache als Zahl, ohne Textfassung", { metadata: { sprache: 1 } }, "en"],
  ["Sprache in Großbuchstaben DE, ohne Textfassung", { metadata: { sprache: "DE" } }, "en"],
  ["Abo ohne metadata", {}, "en"],
  ["Abo mit metadata null", { metadata: null }, "en"],
  ["Textfassung als Zahl", { metadata: { widerruf_beginn_text: 1 } }, "en"],
];

for (const [fall, metadatenFeld, sprache] of SPRACHE_JE_METADATEN) {
  test(`Kündigung im Portal, Abo mit ${fall}: die Kündigung gilt, die Bestätigung kommt ${sprache === "de" ? "deutsch" : "englisch"}`, async (t) => {
    await mitHermes(t, async ({ store, brevo, kuendigen }) => {
      const antwort = await kuendigen(metadatenFeld);

      assert.equal(antwort.status, HTTP_OK, "die Stripe-Meldung scheitert nie an der Sprachangabe");
      assert.equal(store.tenantSubscription(TENANT).cancelAtPeriodEnd, true, "Kündigung ist vermerkt");
      assert.equal(brevo.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt sofort genau eine Bestätigung");
      if (sprache === "de") pruefeDeutscheMail(brevo.mails[0]);
      else pruefeEnglischeMail(brevo.mails[0]);
    });
  });
}

test("durchgehend: Abo auf der deutschen Seite abgeschlossen, die Metadaten des Checkouts stehen am Abo, die Kündigung im Portal bestätigt deutsch", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen, abschliessen }) => {
    const metadata = await abschliessen({ plan: PLAN_SLUG, widerrufBeginn: true, sprache: "de" });
    assert.equal(metadata.sprache, "de", "der Checkout schreibt die Sprache der Seite als subscription_data[metadata][sprache] ans Abo");

    const antwort = await kuendigen({ metadata });

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt sofort genau eine Bestätigung");
    pruefeDeutscheMail(brevo.mails[0]);
  });
});

const NACHVERSAND = [
  ["de", pruefeDeutscheMail],
  ["en", pruefeEnglischeMail],
];

for (const [sprache, pruefeMail] of NACHVERSAND) {
  test(`Nachversand nach gescheitertem ersten Versand: die Sprache "${sprache}" aus dem Abo steht am offenen Auftrag und verfällt nach dem Versand`, async (t) => {
    await mitHermes(t, async ({ store, brevo, kuendigen, nachversand, spracheInDatenbank }) => {
      brevo.faelltAus();

      assert.equal((await kuendigen({ metadata: { sprache } })).status, HTTP_OK);
      assert.equal(brevo.mails.length, 0, "der erste Versand ist gescheitert");
      assert.equal(store.cancellationMailPending(TENANT).pending, true, "der Versandauftrag bleibt offen");
      assert.equal(await spracheInDatenbank(), sprache, "solange der Versand offen ist, steht die Sprache am Mandanten");
      const eingangVorDemVersand = store.cancellationMailPending(TENANT).receivedAt;
      assert.ok(eingangVorDemVersand, "der offene Auftrag hat einen Eingangszeitpunkt");

      brevo.istZurueck();
      await nachversand();

      assert.equal(brevo.mails.length, 1, "der Nachversand hat die Bestätigung verschickt");
      pruefeMail(brevo.mails[0]);
      const vermerk = store.cancellationMailPending(TENANT);
      assert.deepEqual(
        { pending: vermerk.pending, sprache: vermerk.sprache },
        { pending: false, sprache: null },
        "nach dem Versand ist der Auftrag erledigt und die Sprache gelöscht",
      );
      assert.equal(await spracheInDatenbank(), null, "nach dem Versand steht keine Sprache mehr in der Datenbank");
      assert.equal(vermerk.receivedAt, eingangVorDemVersand, "receivedAt bleibt nach dem Versand stehen");
    });
  });
}

test("Nachversand eines alten offenen Vermerks ohne Sprache: die Bestätigung kommt englisch", async (t) => {
  await mitHermes(t, async ({ store, brevo, nachversand }) => {
    store.setTenantSubscription(TENANT, { cancelAtPeriodEnd: true, currentPeriodEnd: NEUES_PERIODENENDE });
    store.setCancellationMailPending(TENANT, { pending: true, receivedAt: VERMERK_AUS_ALTER_ZEIT });

    await nachversand();

    assert.equal(brevo.mails.length, 1);
    pruefeEnglischeMail(brevo.mails[0]);
  });
});

test("Nachversand ohne bekannten Tarif und ohne Periodenende: die englische Bestätigung nennt die Rückfälle, den Eingang mit Uhrzeit und den Anbieter", async (t) => {
  await mitHermes(t, async ({ store, brevo, nachversand }) => {
    store.setTenantSubscription(TENANT, { planSlug: null, currentPeriodEnd: null, cancelAtPeriodEnd: true });
    store.setCancellationMailPending(TENANT, { pending: true, receivedAt: VERMERK_AUS_ALTER_ZEIT });

    await nachversand();

    assert.equal(brevo.mails.length, 1);
    const { text } = brevo.mails[0];
    assert.ok(text.includes("Cancelled contract: your plan"), "ohne Tarif nennt die Mail „your plan“");
    assert.ok(
      text.includes("It takes effect on the end of the current billing period."),
      "ohne Periodenende wird die Kündigung zum Ende des laufenden Abrechnungszeitraums wirksam",
    );
    assert.ok(
      text.includes(`of ${eingangEnglisch(VERMERK_AUS_ALTER_ZEIT)} (Berlin time).`),
      "der Eingang steht mit Datum, Uhrzeit und „(Berlin time)“",
    );
    assert.ok(text.includes(ANBIETERZEILE_ENGLISCH), "die englische Mail nennt den Anbieter Sundartha");
  });
});

const ABSAETZE_UND_WIRKUNGSDATUM = [
  ["en", undefined, (text) => text.includes(`It takes effect on ${wirkungsdatum("en-GB")}.`), /Cancelled contract: Starter\n\nThis is an ordinary cancellation/],
  ["de", "de", (text) => text.includes(`wird wirksam zum ${wirkungsdatum("de-DE")}.`), /Hallo,\n\nhiermit bestätigen/],
];

for (const [fall, sprache, wirkungsdatumOhneUhrzeit, absatz] of ABSAETZE_UND_WIRKUNGSDATUM) {
  test(`Nachversand "${fall}" mit Tarif und Periodenende: das Wirkungsdatum steht ohne Uhrzeit, Absätze trennt genau eine Leerzeile`, async (t) => {
    await mitHermes(t, async ({ store, brevo, nachversand }) => {
      store.setTenantSubscription(TENANT, { cancelAtPeriodEnd: true, currentPeriodEnd: NEUES_PERIODENENDE });
      store.setCancellationMailPending(TENANT, { pending: true, receivedAt: VERMERK_AUS_ALTER_ZEIT, sprache });

      await nachversand();

      assert.equal(brevo.mails.length, 1);
      const { text } = brevo.mails[0];
      assert.ok(wirkungsdatumOhneUhrzeit(text), "das Wirkungsdatum steht ohne Uhrzeit direkt vor dem Satzpunkt");
      assert.match(text, absatz, "zwischen den Absätzen steht genau eine Leerzeile");
    });
  });
}

test("Neustart aus Postgres: der offene Versandauftrag behält die Sprache aus dem Abo, und der Nachversand kommt deutsch", async (t) => {
  await mitHermes(t, async ({ store, brevo, kuendigen, neustart }) => {
    brevo.faelltAus();
    assert.equal((await kuendigen({ metadata: { sprache: "de" } })).status, HTTP_OK);
    assert.equal(brevo.mails.length, 0, "der erste Versand ist gescheitert");
    const eingangVorDemNeustart = store.cancellationMailPending(TENANT).receivedAt;

    const neu = await neustart();

    const vermerk = neu.store.cancellationMailPending(TENANT);
    assert.deepEqual(
      { pending: vermerk.pending, sprache: vermerk.sprache },
      { pending: true, sprache: "de" },
      "nach dem Neustart ist der Auftrag weiter offen und kennt die Sprache der Seite",
    );
    assert.ok(vermerk.receivedAt, "der offene Auftrag hat nach dem Neustart einen Eingangszeitpunkt");
    assert.equal(new Date(vermerk.receivedAt).toISOString(), new Date(eingangVorDemNeustart).toISOString());

    brevo.istZurueck();
    await neu.nachversand();

    assert.equal(brevo.mails.length, 1, "der Nachversand der neuen Instanz hat die Bestätigung verschickt");
    pruefeDeutscheMail(brevo.mails[0]);
    assert.equal(neu.store.cancellationMailPending(TENANT).pending, false, "nach dem Versand ist der Auftrag erledigt");
  });
});
