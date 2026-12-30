import { test, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/eingang.ts";
import { selectMailer, wireWebLogin } from "../../src/wiring/web-login.js";
import { SESSION_COOKIE_NAME } from "../../src/kundenkonto/web-auth.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { makePgTestStore } from "../pg-helpers.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  BREVO_ABO_MESSUNG_SCHLUESSEL,
  STRIPE_ABO_MESSUNG_GEHEIMNIS,
  STRIPE_MAIL_ZAHLUNG_MESSUNG_SCHLUESSEL,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
} from "../gemeinsam/erfundene-geheimnisse.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { mitVergehendenPausen } from "../helpers/pausen-vergehen.js";
import { dauerPunkte, mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_ABGELEHNT = 400;
const HTTP_ZU_VIELE = 429;
const HTTP_FEHLER = 500;
const WORKOS = "https://api.workos.test";
const BREVO_ORIGIN = "https://api.brevo.com";
const BREVO_VERSAND = `${BREVO_ORIGIN}/v3/smtp/email`;
const STRIPE_BASIS = "https://api.stripe.test";
const EMPFAENGER_MAIL = "empfaenger@example.test";
const FEHLERTEXT_MIT_429 = "interner Fehler 429 fuer empfaenger@example.test";
const TENANT = "t_dev-user";
const WORKOS_NUTZER = "user_messung";
const KUNDE = "cus_messung";

const echtesFetch = globalThis.fetch;
const attrappe = { brevo: null, stripe: null, workos: null };
const anfragenAn = { brevo: 0, workos: 0 };

globalThis.fetch = async (url, init = {}) => {
  const ziel = String(url);
  if (ziel === BREVO_VERSAND) {
    anfragenAn.brevo++;
    return attrappe.brevo();
  }
  if (new URL(ziel).origin === WORKOS) {
    anfragenAn.workos++;
    return attrappe.workos(ziel, init);
  }
  if (new URL(ziel).origin === STRIPE_BASIS) return attrappe.stripe(ziel, init);
  return echtesFetch(url, init);
};

const mitStripe = makeStripeStub(config, STRIPE_MAIL_ZAHLUNG_MESSUNG_SCHLUESSEL);

const basis = webLoginBasisKonfiguration(WORKOS);
const KONFIGURATION = {
  ...basis,
  tenancy: { selfServiceEnabled: true, multiTenant: true },
  auth: { ...basis.auth, devLoginEnabled: true, workosManagementApiKey: "" },
  billing: {
    paymentEnabled: true,
    stripeWebhookSecret: STRIPE_ABO_MESSUNG_GEHEIMNIS,
    stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    stripeStarterPriceId: "price_starter",
    stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
    stripeBusinessPriceId: "price_business",
    paymentCurrency: "eur",
    stripeCustomerRetryDelayMs: 0,
    numberSetupFeeCents: 0,
  },
  provisioning: { provisioningCountry: "DE" },
  mail: { smtpHost: "", brevoApiBase: BREVO_ORIGIN, brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL, mailFrom: "absender@example.test" },
};

const brevoOk = () => Response.json({}, { status: HTTP_CREATED });
const brevoFrist = () => Promise.reject(new DOMException("Frist", "TimeoutError"));

const stripeMit = (checkout) => (ziel, init) => {
  const pfad = new URL(ziel).pathname;
  if (pfad === "/v1/customers") return Response.json({ id: KUNDE });
  if (["/v1/checkout/sessions", "/v1/subscriptions"].includes(pfad) && (init.method ?? "GET") === "GET") return Response.json({ object: "list", data: [], has_more: false });
  if (pfad === "/v1/checkout/sessions") return checkout();
  return Response.json({}, { status: 404 });
};
const checkoutOk = () => Response.json({ id: "cs_messung", client_secret: "cs_messung_secret_erfunden" });
const stripeFehler = (status, text) => () => Response.json({ error: { message: text } }, { status });

function workosAntwort({ exchange = HTTP_OK, loeschen = HTTP_OK } = {}) {
  return (ziel, init) => {
    if (ziel.startsWith(`${WORKOS}/user_management/authenticate`)) {
      const sid = Buffer.from(JSON.stringify({ sid: "sess_messung" })).toString("base64url");
      const user = { id: WORKOS_NUTZER, email: "anna@example.test", email_verified: true };
      return Response.json(exchange === HTTP_OK ? { user, access_token: `h.${sid}.s` } : { message: FEHLERTEXT_MIT_429 }, { status: exchange });
    }
    assert.equal(init.method, "DELETE");
    return new Response("", { status: loeschen });
  };
}

async function starteServer({ store, runner, config: konfiguration = KONFIGURATION }) {
  const app = express();
  app.use(express.json());
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration,
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return { port: server.address().port, zeitplaeneAnmelden, close: () => new Promise((resolve) => server.close(resolve)) };
}

const cookiePaare = (res) => {
  const roh = res.headers.getSetCookie();
  return roh.map((c) => c.split(";")[0]).filter((c) => !/=$/.test(c));
};
const stateAus = (res) => {
  const ziel = new URL(res.headers.get("location"));
  return ziel.searchParams.get("state");
};

async function meldeAn(s, runner, { aktiv = false } = {}) {
  const login = await abrufMitFrist(`http://127.0.0.1:${s.port}/auth/dev-login`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: EMPFAENGER_MAIL }),
  });
  const [cookie] = cookiePaare(login);
  assert.ok(cookie.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (aktiv) await runner.withClient((c) => c.query("UPDATE tenant SET status = 'active' WHERE id = $1", [TENANT]));
  return cookie;
}

async function mitServer(lauf, optionen = {}) {
  const { store, runner } = await makePgTestStore();
  const s = await starteServer({ store, runner, ...optionen });
  try {
    return await lauf(s, runner, store);
  } finally {
    await s.close();
  }
}

const oeffneKasse = (s, cookie) =>
  mitVergehendenPausen(() =>
    request("POST", `http://127.0.0.1:${s.port}/api/self-service/billing/checkout-session`, { cookie, body: { plan: "starter" } }),
  );

async function kundenmail(brevo) {
  attrappe.brevo = brevo;
  anfragenAn.brevo = 0;
  const mailer = selectMailer(KONFIGURATION);
  await mailer.sendMail({ to: EMPFAENGER_MAIL, subject: "Bestätigung deiner Kündigung", text: "Hallo," }).catch(() => {});
  return { versuche: anfragenAn.brevo };
}

const ALTE_SITZUNG = { id: "cs_alt", object: "checkout.session", customer: KUNDE };

function stripeMitAbgelaufenerSitzung(ziel, init) {
  const weg = `${init.method ?? "GET"} ${new URL(ziel).pathname}`;
  if (weg === "GET /v1/checkout/sessions") {
    return Response.json({ object: "list", data: [{ ...ALTE_SITZUNG, status: "open" }], has_more: false });
  }
  if (weg === `POST /v1/checkout/sessions/${ALTE_SITZUNG.id}/expire`) return stripeFehler(HTTP_ABGELEHNT, "nicht mehr offen")();
  if (weg === `GET /v1/checkout/sessions/${ALTE_SITZUNG.id}`) return Response.json({ ...ALTE_SITZUNG, status: "expired" });
  return stripeMit(checkoutOk)(ziel, init);
}

const karteMitStripe = (checkout) => karteMitAttrappe(stripeMit(checkout));

async function karteMitAttrappe(stripe) {
  attrappe.stripe = stripe;
  return mitServer((s, runner) =>
    meldeAn(s, runner).then((cookie) => mitStripe(globalThis.fetch, () => oeffneKasse(s, cookie))),
  );
}

async function gemessen(lauf) {
  return mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    const ergebnis = await lauf(telemetrie);
    await telemetrie.spuele();
    return { ergebnis, exporte };
  });
}

const antwortVon = ({ status, body }) => ({ status, body });

test("S3: ein Zeitueberschreitungs-Fehler bei einer Kundenmail zaehlt brevo/mail-senden/zeitueberschreitung", async () => {
  const { exporte } = await gemessen(() => kundenmail(brevoFrist));
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "brevo", vorgang: "mail-senden", ergebnis: "zeitueberschreitung", wert: 1 },
  ]);
});

test("Brevo-Erfolg zaehlt ok, die Dauer steht nur unter anbieter und vorgang, ohne Adresse im Export", async () => {
  const { exporte } = await gemessen(() => kundenmail(brevoOk));
  assert.deepEqual(zaehlerPunkte(exporte), [{ anbieter: "brevo", vorgang: "mail-senden", ergebnis: "ok", wert: 1 }]);
  assert.deepEqual(dauerPunkte(exporte), [{ attribute: { anbieter: "brevo", vorgang: "mail-senden" }, anzahl: 1 }]);
  assert.ok(!JSON.stringify(exporte).includes(EMPFAENGER_MAIL));
});

test("Brevo 429 zaehlt 429, Brevo 500 mit 429 im Text zaehlt fehler", async () => {
  const mitStatus = (status) => () => Response.json({ message: FEHLERTEXT_MIT_429 }, { status });
  const drossel = await gemessen(() => kundenmail(mitStatus(HTTP_ZU_VIELE)));
  assert.deepEqual(zaehlerPunkte(drossel.exporte), [
    { anbieter: "brevo", vorgang: "mail-senden", ergebnis: "429", wert: 1 },
  ]);
  const fehler = await gemessen(() => kundenmail(mitStatus(HTTP_FEHLER)));
  assert.deepEqual(zaehlerPunkte(fehler.exporte), [
    { anbieter: "brevo", vorgang: "mail-senden", ergebnis: "fehler", wert: 1 },
  ]);
  assert.ok(!JSON.stringify(fehler.exporte).includes(EMPFAENGER_MAIL));
});

test("B3: ohne Messung geht eine Kundenmail genau einmal an Brevo", async () => {
  assert.deepEqual(await kundenmail(brevoOk), { versuche: 1 });
});

test("B2: wirft das Erfassen, geht die Kundenmail trotzdem genau einmal hinaus und die Logzeile nennt nur anbieter und vorgang", async () => {
  const { ergebnis } = await gemessen(async (telemetrie) => {
    mock.method(telemetrie, "messeAnbieter", () => {
      throw new Error(`Erfassen kaputt ${EMPFAENGER_MAIL}`);
    });
    const warnung = mock.method(console, "warn", () => {});
    const mail = await kundenmail(brevoOk);
    const zeilen = warnung.mock.calls.map((aufruf) => String(aufruf.arguments[0]));
    warnung.mock.restore();
    return { mail, zeilen, versuche: telemetrie.messeAnbieter.mock.callCount() };
  });
  assert.deepEqual(ergebnis.mail, { versuche: 1 });
  assert.equal(ergebnis.versuche, 1);
  assert.deepEqual(ergebnis.zeilen, ["[anbieter-messung] Erfassen fehlgeschlagen anbieter=brevo vorgang=mail-senden"]);
});

test("S4: scheitert das Anlegen der Abo-Sitzung mit 500, zaehlt stripe/checkout-abo-anlegen/fehler", async () => {
  const { exporte } = await gemessen(() => karteMitStripe(stripeFehler(HTTP_FEHLER, "kaputt")));
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "stripe", vorgang: "checkout-abo-anlegen", ergebnis: "fehler", wert: 1 },
    { anbieter: "stripe", vorgang: "checkout-offene-lesen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "kunde-anlegen", ergebnis: "ok", wert: 1 },
  ]);
});

test("S9: Stripe 429 zaehlt 429 beim Checkout und beim Kunden, die Antwort der Route bleibt gleich", async () => {
  const ohne = await karteMitStripe(stripeFehler(HTTP_ZU_VIELE, "zu viele"));
  const { ergebnis, exporte } = await gemessen(() => karteMitStripe(stripeFehler(HTTP_ZU_VIELE, "zu viele")));
  assert.deepEqual(antwortVon(ergebnis), antwortVon(ohne));
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "stripe", vorgang: "checkout-abo-anlegen", ergebnis: "429", wert: 1 },
    { anbieter: "stripe", vorgang: "checkout-offene-lesen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "kunde-anlegen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "wiederholung", ergebnis: "429", wert: 4 },
  ]);
  attrappe.stripe = (ziel) =>
    new URL(ziel).pathname === "/v1/customers" ? stripeFehler(HTTP_ZU_VIELE, "zu viele")() : checkoutOk();
  const kunde = await gemessen(() =>
    mitServer((s, runner) =>
      meldeAn(s, runner).then((cookie) => mitStripe(globalThis.fetch, () => oeffneKasse(s, cookie))),
    ),
  );
  assert.deepEqual(zaehlerPunkte(kunde.exporte), [
    { anbieter: "stripe", vorgang: "kunde-anlegen", ergebnis: "429", wert: 1 },
    { anbieter: "stripe", vorgang: "wiederholung", ergebnis: "429", wert: 4 },
  ]);
});

test("PM6: ein Stripe-Fehler 500 mit 429 im Text zaehlt fehler, der Text steht nicht im Export", async () => {
  const { exporte } = await gemessen(() => karteMitStripe(stripeFehler(HTTP_FEHLER, FEHLERTEXT_MIT_429)));
  const punkte = zaehlerPunkte(exporte).filter((p) => p.vorgang === "checkout-abo-anlegen");
  assert.deepEqual(punkte, [{ anbieter: "stripe", vorgang: "checkout-abo-anlegen", ergebnis: "fehler", wert: 1 }]);
  assert.ok(!JSON.stringify(exporte).includes("429 fuer"));
});

test("Stripe-Erfolg zaehlt ok fuer beide Vorgaenge, je genau ein Dauer-Eintrag mit nur anbieter und vorgang", async () => {
  const { exporte } = await gemessen(() => karteMitStripe(checkoutOk));
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "stripe", vorgang: "checkout-abo-anlegen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "checkout-offene-lesen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "kunde-anlegen", ergebnis: "ok", wert: 1 },
  ]);
  const dauer = dauerPunkte(exporte).sort((a, b) => a.attribute.vorgang.localeCompare(b.attribute.vorgang));
  assert.deepEqual(dauer, [
    { attribute: { anbieter: "stripe", vorgang: "checkout-abo-anlegen" }, anzahl: 1 },
    { attribute: { anbieter: "stripe", vorgang: "checkout-offene-lesen" }, anzahl: 1 },
    { attribute: { anbieter: "stripe", vorgang: "kunde-anlegen" }, anzahl: 1 },
  ]);
});

test("lehnt Stripe das Ungültigmachen eines abgelaufenen Bezahlfensters ab, sieht der Betreiber die Ablehnung und das Nachlesen der Sitzung einzeln in der Messung, und der Kunde bekommt sein neues Fenster", async () => {
  const { ergebnis, exporte } = await gemessen(() => karteMitAttrappe(stripeMitAbgelaufenerSitzung));
  assert.equal(ergebnis.status, HTTP_OK, ergebnis.body);
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "stripe", vorgang: "checkout-abo-anlegen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "checkout-offene-lesen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "checkout-sitzung-lesen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "checkout-ungueltig-machen", ergebnis: "fehler", wert: 1 },
    { anbieter: "stripe", vorgang: "kunde-anlegen", ergebnis: "ok", wert: 1 },
  ]);
});

test("das Festhalten der Zustimmung an der Checkout-Sitzung zaehlt stripe/checkout-sitzung-festhalten/ok", async () => {
  attrappe.stripe = () => Response.json({ id: "cs_messung", object: "checkout.session", status: "open", customer: null, metadata: { zustimmung: "ja" } });
  const { exporte } = await gemessen(() =>
    mitStripe(globalThis.fetch, () => stripeBilling.setCheckoutSessionMetadata("cs_messung", { zustimmung: "ja" })),
  );
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "stripe", vorgang: "checkout-sitzung-festhalten", ergebnis: "ok", wert: 1 },
  ]);
});

async function anmeldungDurchlaufen(s, exchange) {
  attrappe.workos = workosAntwort({ exchange });
  const start = await abrufMitFrist(`http://127.0.0.1:${s.port}/auth/login`, { redirect: "manual" });
  const state = stateAus(start);
  const cookie = cookiePaare(start).join("; ");
  return abrufMitFrist(`http://127.0.0.1:${s.port}/auth/callback?code=c1&state=${encodeURIComponent(state)}`, {
    redirect: "manual",
    headers: { cookie },
  });
}

test("S5: der Codetausch beim Anmelden zaehlt workos/anmeldung-tauschen/ok", async () => {
  const { exporte, ergebnis } = await gemessen(() => mitServer((s) => anmeldungDurchlaufen(s, HTTP_OK)));
  assert.equal(ergebnis.status, 302);
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "workos", vorgang: "anmeldung-tauschen", ergebnis: "ok", wert: 1 },
  ]);
});

test("Die Login-Weiterleitung allein erzeugt keinen Messwert", async () => {
  const { exporte } = await gemessen(() =>
    mitServer(async (s) => {
      const start = await abrufMitFrist(`http://127.0.0.1:${s.port}/auth/login`, { redirect: "manual" });
      assert.equal(start.status, 302);
    }),
  );
  assert.deepEqual(zaehlerPunkte(exporte), []);
});

test("S8: antwortet WorkOS beim Anmelden mit Status 500 und einer 429 im Fehlertext, zählt das als Fehler und nicht als Drosselung; der Browser bekommt dieselbe Antwort wie ohne Messung", async () => {
  const ohne = await mitServer((s) => anmeldungDurchlaufen(s, HTTP_FEHLER));
  const { ergebnis, exporte } = await gemessen(() => mitServer((s) => anmeldungDurchlaufen(s, HTTP_FEHLER)));
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "workos", vorgang: "anmeldung-tauschen", ergebnis: "fehler", wert: 1 },
  ]);
  assert.equal(ergebnis.status, ohne.status);
  assert.equal(ergebnis.headers.get("location"), ohne.headers.get("location"));
});
