import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";

const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const MS_JE_SEKUNDE = 1_000;
const PAUSIERT = "customer.subscription.paused";
const ZAHLUNG_OFFEN = "invoice.payment_action_required";
const TENANT = "t_sperre";
const KYC_ZIEL = "card";
const KOPIE_OFFEN = "zahlung_offen";
const KOPIE_AKTIV = "aktiv";
const SPERRE_ZEILE_SQL = `SELECT status, kyc_level, suspended_at, abo_zustand FROM tenant WHERE id = $1`;
const KYC_SETZEN_SQL = `UPDATE tenant SET kyc_level = $2 WHERE id = $1`;
const ZEITSPRUNG_MS = 60_000;
const SPERRE_SCHREIBEN = /^UPDATE tenant SET abo_zustand = /;
const KYC_BOOTSTRAP = "id_verified";
const KYC_ZEILE_SQL = `SELECT kyc_level FROM tenant WHERE id = $1`;
const ABO_ENDE = "customer.subscription.deleted";
const STARTER_PREIS = "price_starter_sperre_zwei";
const STRIPE_KONFIG = {
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: "price_business_sperre_zwei",
};
const KOPIE_SPALTE_SQL = "SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant' AND column_name = 'abo_zustand'";
const KOPIE_LESEN_SQL = "SELECT abo_zustand FROM tenant WHERE id = $1";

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

const stripeKunde = (tenantId) => `cus_${tenantId}`;

async function migrierteDatenbank() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  return db;
}

const gemeinsam = await migrierteDatenbank();
let laufendeNummer = 0;

async function zweiInstanzen({ kyc = KYC_ZIEL } = {}, vorQuery) {
  const db = gemeinsam;
  laufendeNummer += 1;
  const tenant = `${TENANT}_${laufendeNummer}`;
  await db.query(
    `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, stripe_customer_id)
     VALUES ($1, 'active', 'Mandant Test', 'Mandant', $2, $3)`,
    [tenant, kyc, stripeKunde(tenant)],
  );
  const runner = runnerFuer(db);
  const a = await instanz(runner);
  const b = await instanz(vorQuery ? runnerFuer(db, vorQuery) : runner);
  return { db, a, b, tenant };
}

const sperreZeile = async (db, tenantId) => (await db.query(SPERRE_ZEILE_SQL, [tenantId])).rows[0];

const kopieSetzen = (speicher, tenantId, zustand) => speicher.setTenantSubscription(tenantId, { zustand });

const kopieVon = async (speicher, tenantId) => (await speicher.tenantSubscription(tenantId)).zustand;

test("Kriterium 15: eine Kopie zahlung_offen, die A setzt, steht sofort in der Datenbank", async () => {
  const { db, a, tenant } = await zweiInstanzen();

  await kopieSetzen(a, tenant, KOPIE_OFFEN);

  assert.equal((await sperreZeile(db, tenant)).abo_zustand, KOPIE_OFFEN);
});

test("Kriterium 15: A sieht die eigene Kopie zahlung_offen, sobald das Schreiben zurueckkehrt", async () => {
  const { a, tenant } = await zweiInstanzen();

  await kopieSetzen(a, tenant, KOPIE_OFFEN);

  assert.equal(await kopieVon(a, tenant), KOPIE_OFFEN);
});

test("Kriterium 15: nach dem eigenen Schreiben zieht die Kopie den Status aus der Datenbank nach", async () => {
  const { db, b, tenant } = await zweiInstanzen();
  assert.equal(await b.tenantInactive(tenant), false, "Ausgangslage: aktiv");
  await db.query(`UPDATE tenant SET status = 'suspended' WHERE id = $1`, [tenant]);

  await kopieSetzen(b, tenant, KOPIE_OFFEN);

  assert.equal(await b.tenantInactive(tenant), true);
});

test("Kriterium 16: Kopie zahlung_offen und Suspendierung von A stehen in der Zeile, und B liest sie", async () => {
  const { db, a, b, tenant } = await zweiInstanzen();
  await kopieSetzen(a, tenant, KOPIE_OFFEN);
  await a.setSuspendedAtIfAbsent(tenant);
  await db.query(`UPDATE tenant SET status = 'suspended' WHERE id = $1`, [tenant]);

  assert.equal(await b.tenantInactive(tenant), true);
  assert.equal(await kopieVon(b, tenant), KOPIE_OFFEN);

  const zeile = await sperreZeile(db, tenant);
  assert.equal(zeile.status, "suspended");
  assert.equal(zeile.abo_zustand, KOPIE_OFFEN);
  assert.ok(zeile.suspended_at, "suspended_at bleibt gesetzt");
});

test("Kriterium 16: die KYC-Stufe von A steht in der Zeile, und B liest sie", async () => {
  const { db, a, b, tenant } = await zweiInstanzen({ kyc: null });

  await a.setKycLevel(tenant, KYC_ZIEL);

  assert.equal((await sperreZeile(db, tenant)).kyc_level, KYC_ZIEL);
  assert.equal(await b.kycReached(tenant, KYC_ZIEL), true);
});

test("Kriterium 17: setzt A die Kopie wieder auf aktiv, steht in der Datenbank aktiv", async () => {
  const { db, a, tenant } = await zweiInstanzen();
  await kopieSetzen(a, tenant, KOPIE_OFFEN);

  await kopieSetzen(a, tenant, KOPIE_AKTIV);

  assert.equal((await sperreZeile(db, tenant)).abo_zustand, KOPIE_AKTIV);
});

test("Schreibfehler: fehlt der Mandant in der Datenbank, bekommt der Aufrufer den Fehler", async () => {
  const { db, b, tenant } = await zweiInstanzen();
  await db.query(`DELETE FROM tenant WHERE id = $1`, [tenant]);

  await assert.rejects(kopieSetzen(b, tenant, KOPIE_OFFEN), /Mandant nicht in der Datenbank/);
});

function angehalten(muster, nummer) {
  const zustand = { gesehen: 0 };
  let freigeben;
  const halt = new Promise((weiter) => {
    freigeben = weiter;
  });
  const haken = (text) => {
    if (!muster.test(text)) return undefined;
    zustand.gesehen += 1;
    return zustand.gesehen === nummer ? halt : undefined;
  };
  return { haken, freigeben: () => freigeben() };
}

test("Kriterium 17: zwei Sperr-Schreiben hintereinander: die Kopie springt nicht auf den aelteren Wert zurueck", async () => {
  const zweites = angehalten(SPERRE_SCHREIBEN, 2);
  const { db, b, tenant } = await zweiInstanzen(undefined, zweites.haken);

  const erst = kopieSetzen(b, tenant, KOPIE_OFFEN);
  const dann = kopieSetzen(b, tenant, KOPIE_AKTIV);
  await erst;

  zweites.freigeben();
  await dann;

  assert.equal(await kopieVon(b, tenant), KOPIE_AKTIV);
  assert.equal((await sperreZeile(db, tenant)).abo_zustand, KOPIE_AKTIV);
});

test("hebt B eine Suspendierung auf, die A nach dem Start von B gesetzt hat, ist sie in der Datenbank aufgehoben", async () => {
  const { db, a, b, tenant } = await zweiInstanzen();
  await a.setSuspendedAtIfAbsent(tenant);
  assert.ok((await sperreZeile(db, tenant)).suspended_at, "Ausgangslage: A hat gesperrt");

  await b.clearSuspendedAt(tenant);

  assert.equal((await sperreZeile(db, tenant)).suspended_at, null);
  assert.equal(await a.tenantSuspendedAt(tenant), null, "auch A liest die aufgehobene Sperre");
});

function signiert(ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(Date.now() / MS_JE_SEKUNDE);
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return { rumpf, signatur: `t=${zeit},v1=${pruefsumme}` };
}

const pausiertEreignis = (id, tenantId, type = PAUSIERT) => ({
  id,
  type,
  created: Math.floor(Date.now() / MS_JE_SEKUNDE),
  data: { object: { id: `sub_${id}`, customer: stripeKunde(tenantId), metadata: { tenant_ref: tenantId } } },
});

const STRIPE_STATUS_JE_EREIGNIS = { [PAUSIERT]: "paused", [ZAHLUNG_OFFEN]: "past_due", [ABO_ENDE]: "canceled" };

function aboBeiStripe(ereignis) {
  const { id, customer } = ereignis.data.object;
  return {
    id,
    object: "subscription",
    customer,
    status: STRIPE_STATUS_JE_EREIGNIS[ereignis.type],
    cancel_at_period_end: false,
    items: { object: "list", data: [{ id: `si_${id}`, price: { id: STARTER_PREIS } }] },
  };
}

async function kopieInDatenbank(db, tenantId) {
  const { rows } = await db.query(KOPIE_SPALTE_SQL);
  assert.equal(rows.length, 1, "die Spalte abo_zustand trägt die Kopie des Kundenzustands");
  const [zeile] = (await db.query(KOPIE_LESEN_SQL, [tenantId])).rows;
  return zeile.abo_zustand;
}

async function webhookAntwort(speicher, ereignis, dienste = {}) {
  const { rumpf, signatur } = signiert(ereignis);
  const abo = aboBeiStripe(ereignis);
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
    sendeAlarm: () => {},
    config: { billing: { paymentEnabled: true, stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS, ...STRIPE_KONFIG } },
    store: speicher,
    audit: () => {},
    billing: stripeAboAttrappe((kunde) => (kunde === abo.customer ? [abo] : [])),
    ...dienste,
  });
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": signatur } }, res);
  return antwort;
}

function schreibenKaputtBei(zustand) {
  return (text) => {
    if (zustand.kaputt && /UPDATE tenant SET/.test(text)) throw new Error("Datenbank weg");
  };
}

const protokolliert = (fehlerausgabe, ...teile) =>
  fehlerausgabe.mock.calls.some(({ arguments: zeile }) => teile.every((teil) => zeile.join(" ").includes(teil)));

test("Schreibfehler: scheitert das Schreiben der Kopie zahlung_offen, bekommt der Aufrufer den Fehler und die Datenbank bleibt unveraendert", async () => {
  const zustand = { kaputt: false };
  const { db, b, tenant } = await zweiInstanzen(undefined, schreibenKaputtBei(zustand));

  zustand.kaputt = true;
  await assert.rejects(kopieSetzen(b, tenant, KOPIE_OFFEN), /Datenbank weg/);
  zustand.kaputt = false;

  assert.equal((await sperreZeile(db, tenant)).abo_zustand, null);
});

test("Schreibfehler: scheitert das Schreiben einer Suspendierung, bekommt der Aufrufer den Fehler", async () => {
  const zustand = { kaputt: false };
  const { b, tenant } = await zweiInstanzen(undefined, schreibenKaputtBei(zustand));

  zustand.kaputt = true;
  await assert.rejects(b.setSuspendedAtIfAbsent(tenant));
  zustand.kaputt = false;

  assert.equal(await b.tenantSuspendedAt(tenant), null, "B liest keine Sperre, die nicht in der Datenbank steht");
});

test("Schreibfehler: scheitert das Schreiben des Zustands zahlung_offen aus einem Stripe-Ereignis, antwortet der Webhook 503 und protokolliert die Ereignis-ID", async (t) => {
  const zustand = { kaputt: false };
  const { db, b, tenant } = await zweiInstanzen(undefined, schreibenKaputtBei(zustand));
  const fehlerausgabe = t.mock.method(console, "error", () => {});

  zustand.kaputt = true;
  const antwort = await webhookAntwort(b, pausiertEreignis("evt_sperre_kaputt", tenant));
  zustand.kaputt = false;

  assert.equal(antwort.status, HTTP_UNAVAILABLE, "Stripe stellt das Ereignis erneut zu");
  assert.deepEqual(antwort.koerper, { error: "event_not_applied" });
  assert.ok(protokolliert(fehlerausgabe, "event=evt_sperre_kaputt"), "das Log nennt die Ereignis-ID");
  assert.equal(await kopieInDatenbank(db, tenant), null);

  const erneut = await webhookAntwort(b, pausiertEreignis("evt_sperre_kaputt", tenant));
  assert.equal(erneut.status, HTTP_OK, "die erneute Zustellung wird angewendet");
  assert.equal(await kopieInDatenbank(db, tenant), "zahlung_offen");
});

const aboEndeDienste = {
  accounts: { setStatus: async () => true },
  sessions: { invalidateByTenant: async () => {} },
};

test("Schreibfehler: scheitert das Schreiben der Suspendierung aus einem Abo-Ende, schreibt die erneute Zustellung suspended_at in die Datenbank", async (t) => {
  const zustand = { kaputt: false };
  const { db, b, tenant } = await zweiInstanzen(undefined, schreibenKaputtBei(zustand));
  t.mock.method(console, "error", () => {});
  await b.setTenantSubscription(tenant, { zustand: KOPIE_AKTIV, subscriptionId: "sub_evt_abo_ende_kaputt" });

  zustand.kaputt = true;
  const antwort = await webhookAntwort(b, pausiertEreignis("evt_abo_ende_kaputt", tenant, ABO_ENDE), aboEndeDienste);
  zustand.kaputt = false;
  assert.equal(antwort.status, HTTP_UNAVAILABLE);

  const erneut = await webhookAntwort(b, pausiertEreignis("evt_abo_ende_kaputt", tenant, ABO_ENDE), aboEndeDienste);
  assert.equal(erneut.status, HTTP_OK);
  const gesetzt = (await sperreZeile(db, tenant)).suspended_at;
  assert.ok(gesetzt, "suspended_at steht in der Datenbank");
  assert.equal(await b.tenantSuspendedAt(tenant), gesetzt);
});

const UHR_START = Date.parse("2026-02-01T00:00:00.000Z");

function uhrAnhalten(t) {
  t.mock.timers.enable({ apis: ["Date"], now: UHR_START });
  return () => t.mock.timers.tick(ZEITSPRUNG_MS);
}

test("Schreibfehler: ist die wiederholte Suspendierung geschrieben, aendert ein weiterer Aufruf ihren Zeitpunkt nicht", async (t) => {
  const zustand = { kaputt: false };
  const { b, db, tenant } = await zweiInstanzen(undefined, schreibenKaputtBei(zustand));
  t.mock.method(console, "error", () => {});
  const spaeter = uhrAnhalten(t);

  zustand.kaputt = true;
  await assert.rejects(b.setSuspendedAtIfAbsent(tenant));
  zustand.kaputt = false;
  await b.setSuspendedAtIfAbsent(tenant);
  const erster = (await sperreZeile(db, tenant)).suspended_at;
  assert.ok(erster, "suspended_at steht in der Datenbank");
  spaeter();

  await b.setSuspendedAtIfAbsent(tenant);
  assert.equal((await sperreZeile(db, tenant)).suspended_at, erster);
});

test("Schreibfehler: scheitert das Schreiben der Kopie zahlung_offen, aendert ein weiterer Aufruf den Zeitpunkt der Suspendierung nicht", async (t) => {
  const zustand = { kaputt: false };
  const { b, db, tenant } = await zweiInstanzen(undefined, schreibenKaputtBei(zustand));
  t.mock.method(console, "error", () => {});
  const spaeter = uhrAnhalten(t);
  await b.setSuspendedAtIfAbsent(tenant);
  const erster = (await sperreZeile(db, tenant)).suspended_at;

  zustand.kaputt = true;
  await assert.rejects(kopieSetzen(b, tenant, KOPIE_OFFEN), /Datenbank weg/);
  zustand.kaputt = false;
  spaeter();

  await b.setSuspendedAtIfAbsent(tenant);
  assert.equal((await sperreZeile(db, tenant)).suspended_at, erster);
});

test("hat A nach dem Start von B gesperrt, behaelt die Sperre den Zeitpunkt von A, wenn B sie noch einmal setzt", async (t) => {
  const { db, a, b, tenant } = await zweiInstanzen();
  const spaeter = uhrAnhalten(t);
  await a.setSuspendedAtIfAbsent(tenant);
  const vonA = (await sperreZeile(db, tenant)).suspended_at;
  spaeter();

  await b.setSuspendedAtIfAbsent(tenant);

  assert.equal((await sperreZeile(db, tenant)).suspended_at, vonA);
});

test("Schreibfehler: scheitert das Aufheben einer Suspendierung, hebt der naechste Aufruf sie in der Datenbank auf", async (t) => {
  const zustand = { kaputt: false };
  const { db, b, tenant } = await zweiInstanzen(undefined, schreibenKaputtBei(zustand));
  t.mock.method(console, "error", () => {});
  await b.setSuspendedAtIfAbsent(tenant);

  zustand.kaputt = true;
  await assert.rejects(b.clearSuspendedAt(tenant));
  zustand.kaputt = false;

  await b.clearSuspendedAt(tenant);
  assert.equal((await sperreZeile(db, tenant)).suspended_at, null);
});

test("Kriterium 15: eine Zahlung, die eine Aktion verlangt, schreibt den Zustand zahlung_offen aus dem Abo bei Stripe in die Datenbank", async () => {
  const { db, b, tenant } = await zweiInstanzen();

  const antwort = await webhookAntwort(b, pausiertEreignis("evt_sperre_frist", tenant, ZAHLUNG_OFFEN));

  assert.equal(antwort.status, HTTP_OK);
  assert.equal(await kopieInDatenbank(db, tenant), "zahlung_offen");
});

async function bootstrapKyc(db) {
  const { rows } = await db.query(KYC_ZEILE_SQL, [BOOTSTRAP_TENANT_ID]);
  return rows[0].kyc_level;
}

test("Bootstrap: eine frische Datenbank gibt dem Bootstrap-Mandanten beim Start die KYC-Stufe", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));

  assert.equal(await bootstrapKyc(db), KYC_BOOTSTRAP);
});

test("Bootstrap: hat der Bootstrap-Mandant schon eine KYC-Stufe, setzt ein neuer Start sie nicht zurueck", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  await db.query(KYC_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, KYC_ZIEL]);

  const neu = await instanz(runnerFuer(db));

  assert.equal(await bootstrapKyc(db), KYC_ZIEL);
  assert.equal(await neu.kycReached(BOOTSTRAP_TENANT_ID, KYC_BOOTSTRAP), false);
});
