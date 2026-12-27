import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_UNAVAILABLE = 503;
const MS_JE_SEKUNDE = 1_000;
const STARTER_PREIS = "price_starter_freischaltung";
const STRIPE_KONFIG = Object.freeze({
  paymentEnabled: true,
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: "price_business_freischaltung",
});
const PERIODENBEGINN = 1_893_456_000;
const PERIODENENDE = 1_896_134_400;
const SUSPENDIERT = "2026-01-01T00:00:00.000Z";
const ZEILE_SQL = "SELECT status, kyc_level, suspended_at, abo_zustand FROM tenant WHERE id = $1";
const KYC_SCHREIBEN = /^\s*UPDATE\s+tenant\s+SET\s+kyc_level\b/i;
const SPERRE_SCHREIBEN = /^\s*UPDATE\s+tenant\s+SET\s+suspended_at\b/i;
const SPERRE_LESEN = /^\s*SELECT\b[\s\S]*\bkyc_level\b[\s\S]*\bFROM\s+tenant\s+WHERE\s+id\s*=/i;

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await pgliteAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

function neuerName(art) {
  laufendeNummer += 1;
  return { tenant: `t_${art}_${laufendeNummer}`, kunde: `cus_${art}_${laufendeNummer}` };
}

async function kundeEintragen(tenant, spalten = {}) {
  const namen = Object.keys(spalten);
  const liste = ["id", "status", "owner_name", "first_name", ...namen].join(", ");
  const platzhalter = ["$1", "'active'", "'Kunde Test'", "'Kunde'", ...namen.map((_, i) => `$${i + 2}`)].join(", ");
  await gemeinsam.query(`INSERT INTO tenant (${liste}) VALUES (${platzhalter})`, [tenant, ...Object.values(spalten)]);
}

const zeile = async (tenant) => (await gemeinsam.query(ZEILE_SQL, [tenant])).rows[0];

function stripeAbo({ id, kunde, status = "active" }) {
  return {
    id,
    object: "subscription",
    customer: kunde,
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: null,
    items: {
      object: "list",
      data: [{ id: `si_${id}`, price: { id: STARTER_PREIS }, current_period_start: PERIODENBEGINN, current_period_end: PERIODENENDE }],
    },
  };
}

function ereignis(id, kunde, type = "customer.subscription.updated") {
  return {
    id,
    type,
    created: Math.floor(jetztMs() / MS_JE_SEKUNDE),
    data: { object: { object: "subscription", id: `sub_${kunde}`, customer: kunde } },
  };
}

function signiert(meldung) {
  const rumpf = JSON.stringify(meldung);
  const zeit = Math.floor(jetztMs() / MS_JE_SEKUNDE);
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return { rumpf, signatur: `t=${zeit},v1=${pruefsumme}` };
}

async function meldungAn(speicher, meldung, { abos = [] } = {}) {
  const { rumpf, signatur } = signiert(meldung);
  const statusWechsel = [];
  const antwort = {};
  const res = {
    status(code) {
      antwort.status = code;
      return this;
    },
    json(koerper) {
      antwort.status ??= HTTP_OK;
      antwort.koerper = koerper;
      return this;
    },
  };
  const route = makeStripeWebhookRoute({
    mandantFuerStripeKunde: (kunde) => speicher.findTenantByCustomer(kunde),
    config: { billing: STRIPE_KONFIG, server: { publicUrl: "https://hermes.freischaltung.invalid" } },
    store: speicher,
    messaging: null,
    sendeAlarm: () => {},
    audit: () => {},
    billing: stripeAboAttrappe((kunde) => abos.filter((abo) => abo.customer === kunde)),
    accounts: { setStatus: async (tenant, status) => statusWechsel.push([tenant, status]) },
    sessions: { invalidateByTenant: async () => {} },
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    numberProvisioner: null,
    nummernFreigabe: null,
    auditStore: { record: async () => {} },
  });
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": signatur } }, res);
  return { ...antwort, statusWechsel };
}

const bezahlt = (kunde, id) => meldungMitAbo({ id, kunde, type: "customer.subscription.updated", status: "active" });
const beendet = (kunde, id) => meldungMitAbo({ id, kunde, type: "customer.subscription.deleted", status: "canceled" });

function meldungMitAbo({ id, kunde, type, status }) {
  return { meldung: ereignis(id, kunde, type), abos: [stripeAbo({ id: `sub_${kunde}`, kunde, status })] };
}

const an = (speicher, { meldung, abos }) => meldungAn(speicher, meldung, { abos });

const fehlerausgabeStumm = (t) => t.mock.method(console, "error", () => {});

test("Meldung bezahlt an A: eine Sperre, die B nach dem Start von A gesetzt hat, ist danach in der Datenbank aufgehoben, und kyc_level steht auf card", async () => {
  const { tenant, kunde } = neuerName("bezahlt");
  await kundeEintragen(tenant, { stripe_customer_id: kunde });
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));
  await b.setSuspendedAtIfAbsent(tenant);
  assert.ok((await zeile(tenant)).suspended_at, "Ausgangslage: B hat den Kunden gesperrt");

  const antwort = await an(a, bezahlt(kunde, "evt_bezahlt"));

  assert.equal(antwort.status, HTTP_OK);
  const danach = await zeile(tenant);
  assert.equal(danach.kyc_level, "card");
  assert.equal(danach.suspended_at, null, "die Sperre ist aufgehoben, obwohl A sie beim Start nicht kannte");
  assert.deepEqual(antwort.statusWechsel, [[tenant, "active"]]);
});

test("Meldung beendet an A: ein Kunde, dessen Sperre B nach dem Start von A aufgehoben hat, ist danach in der Datenbank wieder gesperrt", async () => {
  const { tenant, kunde } = neuerName("beendet");
  await kundeEintragen(tenant, {
    stripe_customer_id: kunde,
    stripe_subscription_id: `sub_${kunde}`,
    abo_zustand: "aktiv",
    kyc_level: "card",
    suspended_at: SUSPENDIERT,
  });
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));
  await b.clearSuspendedAt(tenant);
  assert.equal((await zeile(tenant)).suspended_at, null, "Ausgangslage: B hat die Sperre aufgehoben");

  const antwort = await an(a, beendet(kunde, "evt_beendet"));

  assert.equal(antwort.status, HTTP_OK);
  const danach = await zeile(tenant);
  assert.equal(danach.abo_zustand, "beendet");
  assert.ok(danach.suspended_at, "suspended_at ist gesetzt, obwohl A noch die alte Sperre kannte");
  assert.deepEqual(antwort.statusWechsel, [[tenant, "suspended"]]);
});

test("Scheitert beim Abo-Ende nur das Schreiben der Sperre, antwortet die Meldung 503; die erneute Zustellung sperrt den Kunden und beendet das Abo", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("ende_kaputt");
  await kundeEintragen(tenant, {
    stripe_customer_id: kunde,
    stripe_subscription_id: `sub_${kunde}`,
    abo_zustand: "aktiv",
    kyc_level: "card",
  });
  const zustand = { kaputt: false };
  const a = await instanz(
    runnerFuer(gemeinsam, (text) => {
      if (zustand.kaputt && SPERRE_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
    }),
  );

  zustand.kaputt = true;
  const antwort = await an(a, beendet(kunde, "evt_ende_kaputt"));
  zustand.kaputt = false;

  assert.equal(antwort.status, HTTP_UNAVAILABLE, "Stripe stellt die Meldung erneut zu");
  assert.deepEqual(antwort.koerper, { error: "event_not_applied" });
  assert.equal((await zeile(tenant)).suspended_at, null);

  const erneut = await an(a, beendet(kunde, "evt_ende_kaputt"));
  assert.equal(erneut.status, HTTP_OK);
  const danach = await zeile(tenant);
  assert.ok(danach.suspended_at, "der Kunde ist nach der erneuten Zustellung gesperrt");
  assert.equal(danach.abo_zustand, "beendet");
  assert.deepEqual(erneut.statusWechsel, [[tenant, "suspended"]]);
});

test("Scheitert das Schreiben der KYC-Stufe, antwortet die Meldung bezahlt 503 und das Konto wird nicht aktiviert; die erneute Zustellung schaltet frei", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("kyc_kaputt");
  await kundeEintragen(tenant, { stripe_customer_id: kunde });
  const zustand = { kaputt: false };
  const a = await instanz(
    runnerFuer(gemeinsam, (text) => {
      if (zustand.kaputt && KYC_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
    }),
  );

  zustand.kaputt = true;
  const antwort = await an(a, bezahlt(kunde, "evt_kyc_kaputt"));
  zustand.kaputt = false;

  assert.equal(antwort.status, HTTP_UNAVAILABLE, "Stripe stellt die Meldung erneut zu");
  assert.deepEqual(antwort.koerper, { error: "event_not_applied" });
  assert.deepEqual(antwort.statusWechsel, [], "accounts.setStatus active wird nicht aufgerufen");
  assert.equal((await zeile(tenant)).kyc_level, null);

  const erneut = await an(a, bezahlt(kunde, "evt_kyc_kaputt"));
  assert.equal(erneut.status, HTTP_OK);
  assert.equal((await zeile(tenant)).kyc_level, "card");
  assert.deepEqual(erneut.statusWechsel, [[tenant, "active"]]);
});

test("Scheitert das Aufheben der Sperre, antwortet die Meldung bezahlt 503 und das Konto wird nicht aktiviert; die erneute Zustellung hebt sie auf", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("sperre_kaputt");
  await kundeEintragen(tenant, { stripe_customer_id: kunde, suspended_at: SUSPENDIERT });
  const zustand = { kaputt: false };
  const a = await instanz(
    runnerFuer(gemeinsam, (text) => {
      if (zustand.kaputt && SPERRE_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
    }),
  );

  zustand.kaputt = true;
  const antwort = await an(a, bezahlt(kunde, "evt_sperre_kaputt"));
  zustand.kaputt = false;

  assert.equal(antwort.status, HTTP_UNAVAILABLE);
  assert.deepEqual(antwort.koerper, { error: "event_not_applied" });
  assert.deepEqual(antwort.statusWechsel, []);
  assert.equal((await zeile(tenant)).suspended_at, SUSPENDIERT);

  const erneut = await an(a, bezahlt(kunde, "evt_sperre_kaputt"));
  assert.equal(erneut.status, HTTP_OK);
  assert.equal((await zeile(tenant)).suspended_at, null);
  assert.deepEqual(erneut.statusWechsel, [[tenant, "active"]]);
});

async function retryAn(speicher, tenant) {
  const aufrufe = [];
  const provisioning = {
    triggerTenantProvisioning: async (tenantId) => {
      aufrufe.push(tenantId);
      return { ok: true, wert: { numberId: `num_${tenantId}`, jobId: `job_${tenantId}`, reason: "queued" } };
    },
  };
  const app = await startRouterApp(
    makeOnboardRoutes({ store: speicher, config: {}, audit: () => {}, provisioning, operatorAuth: operatorAuthPassThrough() }),
  );
  try {
    const antwort = await abrufMitFrist(`${app.base}/api/onboard/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: tenant }),
    });
    return { status: antwort.status, body: await antwort.json(), aufrufe };
  } finally {
    await app.close();
  }
}

test("POST /api/onboard/retry auf B: ein Kunde, den A nach einer Meldung bezahlt freigeschaltet hat, wird nicht mit no_verified_subscriber abgelehnt", async () => {
  const { tenant, kunde } = neuerName("retry_frei");
  await kundeEintragen(tenant, { stripe_customer_id: kunde });
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));
  assert.equal((await retryAn(b, tenant)).status, HTTP_FORBIDDEN, "Ausgangslage: ohne KYC-Stufe abgelehnt");

  assert.equal((await an(a, bezahlt(kunde, "evt_retry_frei"))).status, HTTP_OK);
  const antwort = await retryAn(b, tenant);

  assert.notDeepEqual(antwort.body, { error: "no_verified_subscriber" });
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  assert.deepEqual(antwort.aufrufe, [tenant], "B stößt die Bereitstellung der Nummer an");
});

test("POST /api/onboard/retry: ist die Sperre des Kunden nicht lesbar, antwortet B 503 persist_error statt no_verified_subscriber und stößt nichts an", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant } = neuerName("retry_unlesbar");
  await kundeEintragen(tenant, { kyc_level: "card" });
  const zustand = { kaputt: false };
  const b = await instanz(
    runnerFuer(gemeinsam, (text) => {
      if (zustand.kaputt && SPERRE_LESEN.test(text)) throw new Error("Datenbank weg");
    }),
  );

  zustand.kaputt = true;
  const antwort = await retryAn(b, tenant);
  zustand.kaputt = false;

  assert.equal(antwort.status, HTTP_UNAVAILABLE, JSON.stringify(antwort.body));
  assert.deepEqual(antwort.body, { error: "persist_error" }, "ein Lesefehler ist kein Urteil über die Freischaltung");
  assert.deepEqual(antwort.aufrufe, [], "ohne lesbare Freischaltung keine Bereitstellung");
});
