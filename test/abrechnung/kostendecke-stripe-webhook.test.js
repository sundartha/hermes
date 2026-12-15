import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, test } from "node:test";

import express from "express";
import pgTreiber from "pg";

import { abrufMitFrist, fristSignal } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";

const PFAD = "/webhooks/stripe";
const MS_JE_SEKUNDE = 1000;
const JETZT = new Date("2026-09-15T08:00:00.000Z");
const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const MANDANT = "tenant_webhook_decke";
const ABO = "sub_webhook_decke";
const KUNDE = "cus_webhook_decke";
const BUSINESS = 900;
const STARTER = 300;
const ZUERST_S = 1000;
const DANACH_S = 2000;
const NICHT_ANGEWANDT = { error: "event_not_applied" };
const STRIPE_BASIS = "https://stripe.webhook-decke.invalid";
const STARTER_PREIS = "price_starter_webhook_decke";
const BUSINESS_PREIS = "price_business_webhook_decke";
const STRIPE_KONFIG = {
  stripeSecretKey: "sk_test_webhook_decke",
  stripeApiBase: STRIPE_BASIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: BUSINESS_PREIS,
};
const KONFIG = { billing: { paymentEnabled: true, stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS, ...STRIPE_KONFIG } };
const MANDANT_SQL = `INSERT INTO tenant
  (id, status, owner_name, first_name, kyc_level, stripe_subscription_id, stripe_customer_id, stripe_plan_slug)
  VALUES ($1, 'active', 'Mandant Test', 'Mandant', 'card', $2, $3, $4)`;
const DECKE_SQL = "INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $2)";
const DECKEN_LESEN_SQL = "SELECT hard_cap_cents::int AS decke FROM tenant_budget WHERE tenant_id = $1";

let pg;
let makeStripeWebhookRoute;
let poolAufPglite;
let stripeBilling;
let stripeAbos = [];
const echtesFetch = globalThis.fetch;

const starterAbo = () => ({
  id: ABO,
  object: "subscription",
  customer: KUNDE,
  status: "active",
  cancel_at_period_end: false,
  latest_invoice: { total: 0 },
  items: { object: "list", data: [{ id: `si_${ABO}`, price: { id: STARTER_PREIS } }] },
});

function stripeAntwort(adresse) {
  if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === KUNDE)
    return Response.json({ object: "list", data: stripeAbos, has_more: false });
  if (adresse.pathname === `/v1/subscriptions/${ABO}`) return Response.json(starterAbo());
  return Response.json({}, { status: 404 });
}

before(async () => {
  let config;
  [pg, { poolAufPglite }, { makeStripeWebhookRoute }, { stripeBilling }, { config }] = await importNachUmgebung(
    pgStartUmgebung("postgres://attrappe.invalid/hermes", { VOICE_TARIFF_DEFAULT_CENTS: "6" }),
    () => import("../pg-helpers.js"),
    () => import("./server-mit-testdatenbank.js"),
    () => import("../../src/routes/stripe-webhook.ts"),
    () => import("../../src/billing/stripe.ts"),
    () => import("../../src/config.ts"),
  );
  Object.assign(config.billing, STRIPE_KONFIG);
  globalThis.fetch = async (ziel, init) => {
    const adresse = new URL(String(ziel));
    if (adresse.origin === STRIPE_BASIS) return stripeAntwort(adresse);
    return echtesFetch(ziel, { ...init, signal: AbortSignal.any([fristSignal(), ...(init?.signal ? [init.signal] : [])]) });
  };
});

after(() => {
  globalThis.fetch = echtesFetch;
});

async function alsMandant(db, sql, werte) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  return (await db.query(sql, werte)).rows;
}

async function datenbank(t, { planSlug = "business", abos = [starterAbo()] } = {}) {
  stripeAbos = abos;
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: JETZT });
  const db = await pg.pgliteAlsRolleOhneSuperuser();
  const grund = pg.makePgStoreMitSperre({ withClient: (arbeit) => arbeit({ query: db.query, exec: db.exec }) });
  await grund.init();
  await alsMandant(db, MANDANT_SQL, [MANDANT, ABO, KUNDE, planSlug]);
  if (planSlug) await alsMandant(db, DECKE_SQL, [MANDANT, BUSINESS]);
  return db;
}

const decken = async (db) => (await alsMandant(db, DECKEN_LESEN_SQL, [MANDANT])).map((zeile) => zeile.decke);

const abfrageMit = (stoerung, client) => async (text, werte) => {
  if (stoerung.beendet) throw new Error("Instanz beendet");
  if (stoerung.decke && text.includes("INSERT INTO tenant_budget")) throw new Error("Datenbank weg");
  return client.query(text, werte);
};

function poolStoerbar(db, stoerung) {
  poolAufPglite(db);
  const Basis = pgTreiber.Pool;
  pgTreiber.Pool = class extends Basis {
    async connect() {
      const client = await super.connect();
      return { query: abfrageMit(stoerung, client), release: client.release };
    }
  };
}

async function lauschen(t, speicher) {
  const app = express();
  app.use(express.json({ verify: (req, _res, roh) => Object.assign(req, { rawBody: roh }) }));
  app.post(
    PFAD,
    makeStripeWebhookRoute({
      config: KONFIG,
      store: speicher,
      audit: () => {},
      accounts: { setStatus: async () => {} },
      sessions: { invalidateByTenant: async () => {} },
      billing: stripeBilling,
      provision: async () => ({ ok: true, wert: { reason: "already_provisioned" } }),
      messaging: {},
    }),
  );
  const server = await new Promise((fertig) => {
    const offen = app.listen(0, "127.0.0.1", () => fertig(offen));
  });
  const schliessen = () => new Promise((fertig) => server.close(fertig));
  t.after(schliessen);
  return { adresse: `http://127.0.0.1:${server.address().port}${PFAD}`, schliessen };
}

const SPEICHER_MODULE = [
  () => import("../../src/store.js?webhook-decke-1"),
  () => import("../../src/store.js?webhook-decke-2"),
  () => import("../../src/store.js?webhook-decke-3"),
  () => import("../../src/store.js?webhook-decke-4"),
  () => import("../../src/store.js?webhook-decke-5"),
  () => import("../../src/store.js?webhook-decke-6"),
  () => import("../../src/store.js?webhook-decke-7"),
  () => import("../../src/store.js?webhook-decke-8"),
  () => import("../../src/store.js?webhook-decke-9"),
  () => import("../../src/store.js?webhook-decke-10"),
  () => import("../../src/store.js?webhook-decke-11"),
];
let gestartet = 0;

async function instanz(t, db) {
  const stoerung = { decke: false, beendet: false };
  poolStoerbar(db, stoerung);
  const modul = SPEICHER_MODULE[gestartet];
  gestartet += 1;
  const speicher = await oeffneSpeicherAn(await modul());
  const { adresse, schliessen } = await lauschen(t, speicher);

  async function senden(ereignis) {
    const koerper = JSON.stringify(ereignis);
    const zeit = JETZT.getTime() / MS_JE_SEKUNDE;
    const mac = createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${koerper}`).digest("hex");
    const antwort = await abrufMitFrist(adresse, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": `t=${zeit},v1=${mac}` },
      body: koerper,
    });
    return { status: antwort.status, inhalt: await antwort.json() };
  }

  async function hartBeenden() {
    stoerung.beendet = true;
    await schliessen();
  }

  return { senden, stoerung, hartBeenden };
}

const ereignis = ({ id, type, created = ZUERST_S }, object) => ({ id, type, created, data: { object } });
const aboGeaendert = (id, zusatz = {}) =>
  ereignis(
    { id, type: "customer.subscription.updated" },
    {
      id: ABO,
      status: "active",
      customer: KUNDE,
      metadata: { tenant_ref: MANDANT, plan_slug: "starter" },
      ...zusatz,
    },
  );
const erstattet = (id) => ereignis({ id, type: "charge.refunded" }, { customer: KUNDE });

async function gescheitert(t, anfrage, optionen) {
  const db = await datenbank(t, optionen);
  const erste = await instanz(t, db);
  erste.stoerung.decke = true;
  const antwort = await erste.senden(anfrage);
  return { db, erste, antwort };
}

async function pruefeAbgelehnt({ db, antwort }) {
  assert.deepEqual(antwort, { status: HTTP_UNAVAILABLE, inhalt: NICHT_ANGEWANDT });
  assert.deepEqual(await decken(db), [BUSINESS]);
}

test("Tarifwechsel: scheitert das Schreiben der Decke, antwortet der Webhook 503", async (t) => {
  const lauf = await gescheitert(t, aboGeaendert("evt_tarif"));
  await pruefeAbgelehnt(lauf);
});

test("Tarifwechsel: die erneute Zustellung an eine neu gestartete Instanz schreibt die Decke und antwortet 200", async (t) => {
  const { db, erste } = await gescheitert(t, aboGeaendert("evt_wiederholt"));
  await erste.hartBeenden();
  const zweite = await instanz(t, db);

  const antwort = await zweite.senden(aboGeaendert("evt_wiederholt"));

  assert.deepEqual(antwort, { status: HTTP_OK, inhalt: { received: true } });
  assert.deepEqual(await decken(db), [STARTER]);
});

test("Vorgemerktes Kündigen: scheitert das Schreiben der Decke, antwortet der Webhook 503", async (t) => {
  const kuendigung = { ...starterAbo(), cancel_at_period_end: true };
  const lauf = await gescheitert(t, aboGeaendert("evt_kuendigen", { cancel_at_period_end: true }), { abos: [kuendigung] });
  await pruefeAbgelehnt(lauf);
});

test("Erstattung als Weckruf: scheitert das Schreiben der Decke, antwortet der Webhook 503", async (t) => {
  const lauf = await gescheitert(t, erstattet("evt_erstattung"));
  await pruefeAbgelehnt(lauf);
});

test("Abo-Ende ohne Kunde: der Webhook antwortet 200, ohne die Decke anzufassen", async (t) => {
  const ende = ereignis({ id: "evt_ende", type: "customer.subscription.deleted" }, { id: ABO });
  const { db, antwort } = await gescheitert(t, ende);
  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await decken(db), [BUSINESS]);
});

test("Ein neueres Ereignis ohne eigenes Decken-Schreiben holt nach dem harten Neustart die gescheiterte Decke nach", async (t) => {
  const aelter = aboGeaendert("evt_a");
  const { db, erste, antwort } = await gescheitert(t, aelter);
  assert.equal(antwort.status, HTTP_UNAVAILABLE);
  await erste.hartBeenden();
  const zweite = await instanz(t, db);
  const pausiert = ereignis(
    { id: "evt_b", type: "customer.subscription.paused", created: DANACH_S },
    { id: ABO, customer: KUNDE, metadata: { tenant_ref: MANDANT } },
  );
  assert.deepEqual(await decken(db), [BUSINESS]);

  assert.equal((await zweite.senden(pausiert)).status, HTTP_OK);
  assert.deepEqual(await decken(db), [STARTER]);

  assert.equal((await zweite.senden(aelter)).status, HTTP_OK);
  assert.deepEqual(await decken(db), [STARTER]);
});

test("Unbekannter Kunde: ein Geld-Ereignis antwortet 200, ohne Eintrag und ohne die Decke anzufassen", async (t) => {
  const fremd = ereignis({ id: "evt_fremd", type: "charge.refunded" }, { customer: "cus_unbekannt" });
  const { db, antwort } = await gescheitert(t, fremd);

  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await decken(db), [BUSINESS]);
});

test("Unbekanntes Abo ohne Mandanten-Angabe: das Abo-Ende antwortet 200, ohne Eintrag und ohne die Decke anzufassen", async (t) => {
  const fremd = ereignis({ id: "evt_fremdes_abo", type: "customer.subscription.deleted" }, { id: "sub_unbekannt" });
  const { db, antwort } = await gescheitert(t, fremd);

  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await decken(db), [BUSINESS]);
});

test("Mandant ohne Tarif, zu dem Stripe kein Abo kennt: ein Geld-Ereignis antwortet 200 und legt keine Decke an", async (t) => {
  const { db, antwort } = await gescheitert(t, erstattet("evt_ohne_tarif"), { planSlug: null, abos: [] });

  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await decken(db), []);
});
