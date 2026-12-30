import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { once } from "node:events";

import { mitZweiHermesAufPostgres, neueAnrufe, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_UNAVAILABLE = 503;
const MS_JE_SEKUNDE = 1_000;
const WEBHOOK_PFAD = "/webhooks/stripe";
const ZAHLUNG_AN = Object.freeze({
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_sperre",
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_API_BASE: "http://127.0.0.1:9",
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
});
const KOPIE_OFFEN = "zahlung_offen";
const SUSPENDIERT = "2026-01-01T00:00:00.000Z";
const SPERRE_ZEILE_SQL = `SELECT status, kyc_level, suspended_at, abo_zustand FROM tenant WHERE id = $1`;
const SPERRE_SETZEN_SQL = `UPDATE tenant SET abo_zustand = $2 WHERE id = $1`;
const SUSPENDIEREN_SQL = `UPDATE tenant SET status = 'suspended', suspended_at = $2 WHERE id = $1`;
const KYC_SETZEN_SQL = `UPDATE tenant SET kyc_level = $2 WHERE id = $1`;
const SPALTE_VERSTECKT = "abo_zustand_versteckt";
const GATE_FEHLER_AUDIT = "grund=gate_error gate=kyc";

function signiert(ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(Date.now() / MS_JE_SEKUNDE);
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return { rumpf, signatur: `t=${zeit},v1=${pruefsumme}` };
}

const STRIPE_KUNDE = "cus_sperre_zwei";
const PAUSIERTES_ABO = "sub_sperre_zwei";
const KUNDE_SETZEN_SQL = "UPDATE tenant SET stripe_customer_id = $2 WHERE id = $1";

const pausiertEreignis = (id, tenantId) => ({
  id,
  type: "customer.subscription.paused",
  created: Math.floor(Date.now() / MS_JE_SEKUNDE),
  data: { object: { id: PAUSIERTES_ABO, customer: STRIPE_KUNDE, metadata: { tenant_ref: tenantId } } },
});

const pausiertesAbo = () => ({
  id: PAUSIERTES_ABO,
  object: "subscription",
  customer: STRIPE_KUNDE,
  status: "paused",
  cancel_at_period_end: false,
  items: { object: "list", data: [{ id: `si_${PAUSIERTES_ABO}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID } }] },
});

async function stripeMitPausiertemAbo(t) {
  const server = http.createServer((anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://stripe.invalid");
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === STRIPE_KUNDE)
      return antwort.end(JSON.stringify({ object: "list", data: [pausiertesAbo()], has_more: false }));
    return antwort.end(JSON.stringify(pausiertesAbo()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((zu) => server.close(zu)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function abgelehntMit(instanz, { rufeAn, anbieter }, { status, audit }) {
  const vorher = anbieter.starts().length;
  const res = await rufeAn(instanz);
  assert.equal(res.status, status);
  assert.equal(anbieter.starts().length, vorher, "die Attrappe zaehlt keinen Anrufstart");
  assert.match(instanz.stdout, new RegExp(`place_call_denied.*${audit}`));
}

test("Kriterium 15 und 17: eine Kopie zahlung_offen in der Datenbank lehnt B mit Grund abo ab, wieder aktiv startet B wieder", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, {}, async ({ b, anbieter, sql }) => {
    const { rufeAn } = neueAnrufe();
    assert.equal((await rufeAn(b)).status, HTTP_OK, "Ausgangslage: ohne Sperre startet B den Anruf");
    assert.equal(anbieter.starts().length, 1);

    await sql(SPERRE_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, KOPIE_OFFEN]);
    await abgelehntMit(b, { rufeAn, anbieter }, { status: HTTP_FORBIDDEN, audit: "grund=abo" });

    await sql(SPERRE_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, "aktiv"]);
    assert.equal((await rufeAn(b)).status, HTTP_OK, "wieder aktiv, dieselbe Instanz startet wieder");
    assert.equal(anbieter.starts().length, 2);
  });
});

test("Kriterium 15: ein signiertes Stripe-Ereignis weckt A, Stripe meldet das Abo pausiert, B lehnt place_call mit Grund abo ab", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const env = { ...ZAHLUNG_AN, STRIPE_API_BASE: await stripeMitPausiertemAbo(t) };
  await mitZweiHermesAufPostgres(t, { env }, async ({ b, starte, anbieter, sql, aenderungen }) => {
    const { rufeAn } = neueAnrufe();
    await sql(SPERRE_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, "aktiv"]);
    await sql(KUNDE_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, STRIPE_KUNDE]);
    const a = await starte();
    const { rumpf, signatur } = signiert(pausiertEreignis("evt_sperre_zwei", BOOTSTRAP_TENANT_ID));

    const eingang = await abrufMitFrist(`${a.localUrl}${WEBHOOK_PFAD}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": signatur },
      body: rumpf,
    });
    assert.equal(eingang.status, HTTP_OK, "A nimmt das Ereignis an");
    await warteBis(t, { quellen: [aenderungen] }, () => stripeKundeVerarbeitet(sql, STRIPE_KUNDE));

    await abgelehntMit(b, { rufeAn, anbieter }, { status: HTTP_FORBIDDEN, audit: "grund=abo" });
    assert.equal(anbieter.starts().length, 0);
  });
});

test("Kriterium 15: ein suspendierter Mandant in der Datenbank lehnt B ab", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, {}, async ({ b, anbieter, sql }) => {
    const { rufeAn } = neueAnrufe();
    await sql(SUSPENDIEREN_SQL, [BOOTSTRAP_TENANT_ID, SUSPENDIERT]);

    await abgelehntMit(b, { rufeAn, anbieter }, { status: HTTP_FORBIDDEN, audit: "grund=abo" });
  });
});

test("Kriterium 15: eine KYC-Stufe, die in der Datenbank sinkt, lehnt B ab", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, {}, async ({ b, anbieter, sql }) => {
    const { rufeAn } = neueAnrufe();
    await sql(KYC_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, "none"]);

    await abgelehntMit(b, { rufeAn, anbieter }, { status: HTTP_FORBIDDEN, audit: "grund=kyc" });
  });
});

test("Kriterium 16: der letzte Flush von B hebt Kopie zahlung_offen, Suspendierung und KYC-Stufe nicht auf", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, {}, async ({ b, starte, sql }) => {
    await sql(SPERRE_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, KOPIE_OFFEN]);
    await sql(SUSPENDIEREN_SQL, [BOOTSTRAP_TENANT_ID, SUSPENDIERT]);
    await sql(KYC_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, "none"]);

    await b.stop();
    await starte();

    const { rows } = await sql(SPERRE_ZEILE_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.equal(rows[0].abo_zustand, KOPIE_OFFEN);
    assert.equal(rows[0].status, "suspended");
    assert.equal(rows[0].suspended_at, SUSPENDIERT);
    assert.equal(rows[0].kyc_level, "none");
  });
});

test("Kriterium 18: sind die Sperr-Spalten nicht lesbar, lehnt B ab und der Grund steht im Audit", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, {}, async ({ b, anbieter, sql }) => {
    const { rufeAn } = neueAnrufe();
    await sql(`ALTER TABLE tenant RENAME COLUMN abo_zustand TO ${SPALTE_VERSTECKT}`);
    try {
      await abgelehntMit(b, { rufeAn, anbieter }, { status: HTTP_UNAVAILABLE, audit: GATE_FEHLER_AUDIT });
    } finally {
      await sql(`ALTER TABLE tenant RENAME COLUMN ${SPALTE_VERSTECKT} TO abo_zustand`);
    }

    assert.equal((await rufeAn(b)).status, HTTP_OK, "wieder lesbar, startet B wieder");
    assert.equal(anbieter.starts().length, 1);
  });
});

const AKTIVER_KUNDE = "cus_aktiv_nach_start";
const AKTIVES_ABO = "sub_aktiv_nach_start";
const ZAHLART_DES_ABOS = "pm_aktiv_nach_start";
const PERIODENBEGINN = 1_893_456_000;
const PERIODENENDE = 1_896_134_400;
const ABO_ZEILE_SQL = "SELECT abo_zustand, stripe_payment_method_id FROM tenant WHERE id = $1";

const aktivesAbo = () => ({
  id: AKTIVES_ABO,
  object: "subscription",
  customer: AKTIVER_KUNDE,
  status: "active",
  cancel_at_period_end: false,
  default_payment_method: ZAHLART_DES_ABOS,
  items: {
    object: "list",
    data: [{ id: `si_${AKTIVES_ABO}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID }, current_period_start: PERIODENBEGINN, current_period_end: PERIODENENDE }],
  },
});

async function stripeMitAktivemAbo(t) {
  const server = http.createServer((anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://stripe.invalid");
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === AKTIVER_KUNDE)
      return antwort.end(JSON.stringify({ object: "list", data: [aktivesAbo()], has_more: false }));
    if (adresse.pathname.startsWith("/v1/payment_methods/"))
      return antwort.end(JSON.stringify({ id: ZAHLART_DES_ABOS, object: "payment_method", type: "card" }));
    return antwort.end(JSON.stringify(aktivesAbo()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((zu) => server.close(zu)));
  return `http://127.0.0.1:${server.address().port}`;
}

const aktivEreignis = (id) => ({
  id,
  type: "customer.subscription.updated",
  created: Math.floor(Date.now() / MS_JE_SEKUNDE),
  data: { object: { object: "subscription", id: AKTIVES_ABO, customer: AKTIVER_KUNDE } },
});

test("Stripe-Kundennummer erst nach dem Start von A gesetzt: eine Meldung aktiv an A schreibt das Abo, danach startet B place_call", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const env = { ...ZAHLUNG_AN, STRIPE_API_BASE: await stripeMitAktivemAbo(t) };
  await mitZweiHermesAufPostgres(t, { env }, async ({ a, b, anbieter, sql, aenderungen }) => {
    const { rufeAn } = neueAnrufe();
    await sql(SPERRE_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, "beendet"]);
    await sql(KUNDE_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, AKTIVER_KUNDE]);
    await abgelehntMit(b, { rufeAn, anbieter }, { status: HTTP_FORBIDDEN, audit: "grund=abo" });

    const { rumpf, signatur } = signiert(aktivEreignis("evt_aktiv_nach_start"));
    const eingang = await abrufMitFrist(`${a.localUrl}${WEBHOOK_PFAD}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": signatur },
      body: rumpf,
    });
    assert.equal(eingang.status, HTTP_OK, "A nimmt das Ereignis an");
    await warteBis(t, { quellen: [aenderungen] }, () => stripeKundeVerarbeitet(sql, AKTIVER_KUNDE));
    assert.doesNotMatch(a.stdout, /stripe_webhook_ignored.*no_tenant/, "A findet den Kunden in der Datenbank");
    const { rows } = await sql(ABO_ZEILE_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.equal(rows[0].abo_zustand, "aktiv");
    assert.equal(rows[0].stripe_payment_method_id, ZAHLART_DES_ABOS);

    assert.equal((await rufeAn(b)).status, HTTP_OK, "B lehnt nicht mehr mit dem Grund abo ab");
    assert.equal(anbieter.starts().length, 1);
  });
});

const KYC_ZEILE_SQL = "SELECT status, kyc_level, suspended_at, abo_zustand FROM tenant WHERE id = $1";
const BEENDETES_ABO = "sub_beendet_nach_start";
const BEENDETER_KUNDE = "cus_beendet_nach_start";
const ABO_BEENDET_SQL = "UPDATE tenant SET stripe_customer_id = $2, stripe_subscription_id = $3, abo_zustand = 'aktiv' WHERE id = $1";
const SPERRE_AUFHEBEN_SQL = "UPDATE tenant SET suspended_at = NULL WHERE id = $1";
const SPERRZEIT_SETZEN_SQL = "UPDATE tenant SET suspended_at = $2 WHERE id = $1";

const beendetesAbo = () => ({
  id: BEENDETES_ABO,
  object: "subscription",
  customer: BEENDETER_KUNDE,
  status: "canceled",
  cancel_at_period_end: false,
  items: { object: "list", data: [{ id: `si_${BEENDETES_ABO}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID } }] },
});

async function stripeMitBeendetemAbo(t) {
  const server = http.createServer((anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://stripe.invalid");
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === BEENDETER_KUNDE)
      return antwort.end(JSON.stringify({ object: "list", data: [beendetesAbo()], has_more: false }));
    return antwort.end(JSON.stringify(beendetesAbo()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((zu) => server.close(zu)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function webhookAn(instanz, ereignis) {
  const { rumpf, signatur } = signiert(ereignis);
  return abrufMitFrist(`${instanz.localUrl}${WEBHOOK_PFAD}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": signatur },
    body: rumpf,
  });
}

test("Meldung bezahlt an A: Sperre und fehlende KYC-Stufe, die nach dem Start von A in die Datenbank kamen, sind aufgehoben, und B startet place_call", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const env = { ...ZAHLUNG_AN, STRIPE_API_BASE: await stripeMitAktivemAbo(t) };
  await mitZweiHermesAufPostgres(t, { env }, async ({ a, b, anbieter, sql, aenderungen }) => {
    const { rufeAn } = neueAnrufe();
    await sql(SUSPENDIEREN_SQL, [BOOTSTRAP_TENANT_ID, SUSPENDIERT]);
    await sql(KUNDE_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, AKTIVER_KUNDE]);
    await sql(KYC_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, "none"]);
    await abgelehntMit(b, { rufeAn, anbieter }, { status: HTTP_FORBIDDEN, audit: "grund=kyc" });

    const eingang = await webhookAn(a, aktivEreignis("evt_bezahlt_nach_sperre"));
    assert.equal(eingang.status, HTTP_OK, "A nimmt das Ereignis an");
    await warteBis(t, { quellen: [aenderungen] }, () => stripeKundeVerarbeitet(sql, AKTIVER_KUNDE));

    const { rows } = await sql(KYC_ZEILE_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.equal(rows[0].kyc_level, "card");
    assert.equal(rows[0].suspended_at, null, "die Sperre ist in der Datenbank aufgehoben");
    assert.equal(rows[0].status, "active");
    assert.equal((await rufeAn(b)).status, HTTP_OK, "B besteht die Abo- und KYC-Prüfung");
    assert.equal(anbieter.starts().length, 1);
  });
});

test("Meldung beendet an A: eine Sperre, die nach dem Start von A aufgehoben wurde, ist wieder gesetzt, und B lehnt place_call mit Grund abo ab", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const env = { ...ZAHLUNG_AN, STRIPE_API_BASE: await stripeMitBeendetemAbo(t) };
  await mitZweiHermesAufPostgres(t, { env }, async ({ b, starte, anbieter, sql, aenderungen }) => {
    const { rufeAn } = neueAnrufe();
    await sql(ABO_BEENDET_SQL, [BOOTSTRAP_TENANT_ID, BEENDETER_KUNDE, BEENDETES_ABO]);
    await sql(SPERRZEIT_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, SUSPENDIERT]);
    const a = await starte();
    await sql(SPERRE_AUFHEBEN_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.equal((await rufeAn(b)).status, HTTP_OK, "Ausgangslage: B startet den Anruf");

    const ende = { ...pausiertEreignis("evt_beendet_nach_aufheben", BOOTSTRAP_TENANT_ID), type: "customer.subscription.deleted" };
    ende.data = { object: { object: "subscription", id: BEENDETES_ABO, customer: BEENDETER_KUNDE } };
    const eingang = await webhookAn(a, ende);
    assert.equal(eingang.status, HTTP_OK, "A nimmt das Ereignis an");
    await warteBis(t, { quellen: [aenderungen] }, () => stripeKundeVerarbeitet(sql, BEENDETER_KUNDE));

    const { rows } = await sql(KYC_ZEILE_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.equal(rows[0].abo_zustand, "beendet");
    assert.ok(rows[0].suspended_at, "suspended_at ist in der Datenbank gesetzt");
    await abgelehntMit(b, { rufeAn, anbieter }, { status: HTTP_FORBIDDEN, audit: "grund=abo" });
  });
});
