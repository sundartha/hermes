import assert from "node:assert/strict";
import test from "node:test";

import { meldeAnUeberNachbau } from "../gemeinsam/anmeldung-am-nachbau.js";
import {
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  ERSATZ_ZUGANG_TESTWERT,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_VERWALTUNG_SCHLUESSEL,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { BASE_ENV, PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { neuerBrowser } from "../helpers/kasse-im-browser.js";
import { meldetAn, ZAHLUNGSSTATUS, ZUSTAND } from "../helpers/rueckkehr-nach-kauf.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { starteDurchleitung, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = { timeout: 180_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const STRIPE_MELDUNG_PFAD = "/webhooks/stripe";
const BEZAHLEN_PFAD = "/ersatz/kasse-bezahlen";
const BERICHTIGEN_PFAD = "/api/self-service/konto-email";
const GEMELDETER_KUNDE_SQL = "SELECT kunde FROM stripe_kunde_abgleich";
const EMAIL = "kaeufer@last.invalid";
const BERICHTIGT = "kaeufer.richtig@last.invalid";

function hermesUmgebung(ersatz) {
  return {
    MULTI_TENANT: "true",
    SELF_SERVICE_ENABLED: "true",
    DEV_LOGIN_ENABLED: "false",
    SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    OIDC_CLIENT_ID: "client_ersatz_kauf",
    OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
    WORKOS_API_BASE: ersatz.url,
    WORKOS_MANAGEMENT_API_KEY: WORKOS_VERWALTUNG_SCHLUESSEL,
    STRIPE_API_BASE: ersatz.url,
    STRIPE_SECRET_KEY: ERSATZ_ZUGANG_TESTWERT,
    STRIPE_PUBLISHABLE_KEY: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    STRIPE_WEBHOOK_SECRET: ERSATZ_STRIPE_TESTGEHEIMNIS,
    ...PLAN_PRICE_BOOT_ENV,
    STRIPE_NUMBER_SETUP_PRICE_ID: "price_test_einrichtung_kauf",
    TELNYX_API_BASE: ersatz.url,
    TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  };
}

async function mitHermesAmErsatz(t, ablauf) {
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: durchleitung.url });
  const srv = await starteHermesAufTestdatenbank({ env: hermesUmgebung(ersatz) });
  try {
    durchleitung.zeigeAuf(srv.localUrl);
    const browser = neuerBrowser({ basis: srv.localUrl, publicUrl: BASE_ENV.PUBLIC_URL, danachRuhig: (arbeit) => arbeit() });
    const gemeldeterKauf = async () => {
      const meldung = await warteBis(t, { quellen: [durchleitung.quelle] }, () =>
        durchleitung.meldungen().find((eintrag) => eintrag.pfad === STRIPE_MELDUNG_PFAD && eintrag.status !== null),
      );
      assert.equal(meldung.status, HTTP_OK, "Hermes nimmt die Meldung des Ersatzes über den Kauf an");
    };
    const verarbeiteterKauf = async () => {
      await gemeldeterKauf();
      const { rows: [{ kunde }] } = await srv.sql(GEMELDETER_KUNDE_SQL);
      await srv.warteBis(t, () => stripeKundeVerarbeitet(srv.sql, kunde));
    };
    await ablauf({ ersatz, basis: srv.localUrl, browser, gemeldeterKauf, verarbeiteterKauf });
    assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "Hermes ruft beim Kauf nichts auf, was der Ersatz nicht kennt");
  } finally {
    await srv.stop();
  }
}

async function bezahle(ersatz, angaben) {
  const antwort = await ersatz.hole(BEZAHLEN_PFAD, {
    method: "POST",
    headers: { ...ZUGANGS_KOPF, "content-type": "application/json" },
    body: JSON.stringify(angaben),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der Käufer bezahlt beim Ersatz: ${text}`);
  return JSON.parse(text);
}

async function bezahlteKasse({ ersatz, browser }) {
  const { koerper } = await browser.oeffneKasse("starter");
  const freigabe = await browser.drueckeKnopf({ email: EMAIL });
  assert.deepEqual({ status: freigabe.status, koerper: freigabe.koerper }, { status: HTTP_OK, koerper: { bereit: true } }, "der Knopf gibt die Zahlung frei");
  return bezahle(ersatz, { kasse: koerper.kasse, email: EMAIL, name: "Max Muster" });
}

async function siehtSeinAbo(basis, { sitzung, email }) {
  const zahlung = await request("GET", `${basis}${ZAHLUNGSSTATUS}`, { cookie: sitzung });
  assert.equal(zahlung.status, HTTP_OK, zahlung.body);
  const { status, planSlug, hasCard } = JSON.parse(zahlung.body);
  assert.deepEqual({ status, planSlug, hasCard }, { status: "active", planSlug: "starter", hasCard: true }, "sein Konto hat das gekaufte Abo mit Karte");
  const zustand = await request("GET", `${basis}${ZUSTAND}`, { cookie: sitzung });
  assert.equal(zustand.status, HTTP_OK, zustand.body);
  assert.equal(JSON.parse(zustand.body).accountEmail, email, "sein Konto trägt seine E-Mail");
}

test("Gegen den Ersatz-Server kauft ein Besucher ohne Anmeldung: öffnen, zustimmen, bezahlen, zurückkommen. Danach ist er angemeldet, hat sein Abo und kann seine E-Mail berichtigen", ZEITGRENZE, async (t) => {
  await mitHermesAmErsatz(t, async ({ ersatz, basis, browser, gemeldeterKauf }) => {
    const kasse = await bezahlteKasse({ ersatz, browser });

    const sitzung = meldetAn(await browser.folge(kasse.return_url.replace("{CHECKOUT_SESSION_ID}", kasse.id)));
    await siehtSeinAbo(basis, { sitzung, email: EMAIL });

    const berichtigt = await request("POST", `${basis}${BERICHTIGEN_PFAD}`, { cookie: sitzung, body: { email: BERICHTIGT } });
    assert.equal(berichtigt.status, HTTP_OK, `die E-Mail lässt sich bei WorkOS und Stripe ändern: ${berichtigt.body}`);
    await siehtSeinAbo(basis, { sitzung: await meldeAnUeberNachbau(basis, BERICHTIGT), email: BERICHTIGT });
    const vorherige = await request("GET", `${basis}${ZAHLUNGSSTATUS}`, { cookie: sitzung });
    assert.equal(vorherige.status, HTTP_NICHT_ANGEMELDET, "die bestätigte Anmeldung gehört zum gekauften Konto und beendet die Sitzung aus dem Kauf");
    await gemeldeterKauf();
  });
});

test("Schließt der Käufer gegen den Ersatz-Server nach dem Bezahlen den Browser, entsteht sein Konto aus der Meldung des Ersatzes, und er findet das Abo nach der Anmeldung mit seiner E-Mail", ZEITGRENZE, async (t) => {
  await mitHermesAmErsatz(t, async ({ ersatz, basis, browser, verarbeiteterKauf }) => {
    await bezahlteKasse({ ersatz, browser });
    await verarbeiteterKauf();
    await siehtSeinAbo(basis, { sitzung: await meldeAnUeberNachbau(basis, EMAIL), email: EMAIL });
  });
});
