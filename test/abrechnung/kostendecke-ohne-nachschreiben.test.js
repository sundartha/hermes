import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { PRICES } from "../_prices.js";
import { fristSignal } from "../gemeinsam/antwortfrist.mjs";
import {
  STRIPE_LESEN_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";

const STRIPE_BASIS = "http://127.0.0.1:1";

Object.assign(process.env, {
  PAYMENT_ENABLED: "true",
  STRIPE_API_BASE: STRIPE_BASIS,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: "price_decke_starter",
  STRIPE_BUSINESS_PRICE_ID: "price_decke_business",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
  VOICE_TARIFF_DEFAULT_CENTS: "6",
});

const { starteHermesMitPglite } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({
  alarmPostfach: "postfach@kv2.invalid",
  ohneStartanruf: true,
});
const { makePgStoreMitSperre, nutzungAuffrischenVon } = await import("../pg-helpers.js");
const store = await import("../../src/store.js");

const SCHREIBFEHLER_LOG = "[pg] tenant-budget fehlgeschlagen:";
const KUNDE = "cus_ohne_nachschreiben";
const ABO = "sub_ohne_nachschreiben";
const BUSINESS = 900;
const STARTER = 300;
const NIEDRIGER = 100;
const MEHR_ALS_ABSTAND_MS = 30_001;
const MS_JE_SEKUNDE = 1000;
const JETZT = new Date("2026-09-15T08:00:00.000Z");
const ZEIT_S = JETZT.getTime() / MS_JE_SEKUNDE;
const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const CFG = { ...PRICES, defaultTenantBudgetCents: 1000, budgetMonthEnabled: false };
const DECKEN_SQL = "SELECT hard_cap_cents::int AS decke FROM tenant_budget WHERE tenant_id = $1";
const MANDANT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const STOERUNG_SQL = `CREATE SEQUENCE decke_versuche;
  CREATE TABLE decke_ausfall (an boolean);
  CREATE FUNCTION decke_pruefen() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    PERFORM nextval('decke_versuche');
    IF EXISTS (SELECT 1 FROM decke_ausfall) THEN RAISE EXCEPTION 'Datenbank weg'; END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER decke_pruefen BEFORE INSERT ON tenant_budget FOR EACH ROW EXECUTE FUNCTION decke_pruefen();`;
const AUSFALL_AN_SQL = "INSERT INTO decke_ausfall VALUES (true)";
const AUSFALL_AUS_SQL = "DELETE FROM decke_ausfall";
const VERSUCHE_SQL =
  "SELECT CASE WHEN is_called THEN last_value::int ELSE 0 END AS anzahl FROM decke_versuche";

let eingerichtet;
let zustellungen = 0;

async function einrichten() {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  store.setTenantStripe(tenantId, { customerId: KUNDE });
  await store.drainFlushes();
  await hermes.db.exec(STOERUNG_SQL);
  return { hermes, tenantId };
}

function tarifwechsel(tenantId) {
  zustellungen += 1;
  return {
    id: `evt_ohne_nachschreiben_${zustellungen}`,
    type: "customer.subscription.updated",
    created: ZEIT_S + zustellungen,
    data: {
      object: {
        id: ABO,
        status: "active",
        customer: KUNDE,
        metadata: { tenant_ref: tenantId, plan_slug: "starter" },
      },
    },
  };
}

const starterAbo = () => ({
  id: ABO,
  object: "subscription",
  customer: KUNDE,
  status: "active",
  cancel_at_period_end: false,
  latest_invoice: { total: 0 },
  items: { object: "list", data: [{ id: `si_${ABO}`, price: { id: "price_decke_starter" } }] },
});

function stripeAntwort(adresse) {
  if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === KUNDE)
    return Response.json({ object: "list", data: [starterAbo()], has_more: false });
  if (adresse.pathname === `/v1/subscriptions/${ABO}`) return Response.json(starterAbo());
  return Response.json({}, { status: 404 });
}

async function mitStripeAbo(ablauf) {
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = async (ziel, init) => {
    const adresse = new URL(String(ziel));
    if (adresse.origin === STRIPE_BASIS) return stripeAntwort(adresse);
    return echtesFetch(ziel, { ...init, signal: AbortSignal.any([fristSignal(), ...(init?.signal ? [init.signal] : [])]) });
  };
  try {
    return await ablauf();
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

async function zustellen(hermes, ereignis) {
  const koerper = JSON.stringify(ereignis);
  const mac = createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS)
    .update(`${ZEIT_S}.${koerper}`)
    .digest("hex");
  const antwort = await mitStripeAbo(() =>
    hermes.anfrage("/webhooks/stripe", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${ZEIT_S},v1=${mac}` },
      body: koerper,
    }),
  );
  await antwort.arrayBuffer();
  await store.drainFlushes();
  return antwort.status;
}

async function aufBusiness(t) {
  eingerichtet ??= einrichten();
  const { hermes, tenantId } = await eingerichtet;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: JETZT });
  const { db } = hermes;
  await db.query(AUSFALL_AUS_SQL);
  store.setTenantSubscription(tenantId, { subscriptionId: ABO, planSlug: "business" });
  await store.drainFlushes();
  const decken = () =>
    db.transaction(async (transaktion) => {
      await transaktion.query(MANDANT_SQL, [tenantId]);
      const { rows } = await transaktion.query(DECKEN_SQL, [tenantId]);
      return rows.map((zeile) => zeile.decke);
    });
  assert.deepEqual(await decken(), [BUSINESS]);
  const log = t.mock.method(console, "error", () => {});
  const meldungen = () => {
    const alle = log.mock.calls.map(({ arguments: teile }) => teile);
    return alle.filter(([kopf]) => kopf === SCHREIBFEHLER_LOG);
  };
  const stoeren = (an) => db.query(an ? AUSFALL_AN_SQL : AUSFALL_AUS_SQL);
  const versuche = async () => {
    const { rows } = await db.query(VERSUCHE_SQL);
    return rows[0].anzahl;
  };
  const rechnetMit = () => store.tenantBudgetSnapshot(tenantId, CFG).capCents;
  const auffrischen = () => nutzungAuffrischenVon(store.load(), tenantId);
  const zweiteInstanzSetzt = async (cents) => {
    const zweite = makePgStoreMitSperre({
      withClient: (arbeit) =>
        arbeit({ query: (sql, werte) => db.query(sql, werte), exec: (sql) => db.exec(sql) }),
    });
    await zweite.init();
    zweite.setTenantBudget(tenantId, { budgetCents: cents, hardCapCents: cents });
    await zweite.drainFlushes();
  };
  return {
    hermes,
    tenantId,
    decken,
    meldungen,
    stoeren,
    versuche,
    rechnetMit,
    auffrischen,
    zweiteInstanzSetzt,
  };
}

async function gescheiterterWechsel(t) {
  const lauf = await aufBusiness(t);
  const ereignis = tarifwechsel(lauf.tenantId);
  await lauf.stoeren(true);
  assert.equal(await zustellen(lauf.hermes, ereignis), HTTP_UNAVAILABLE);
  assert.deepEqual(lauf.meldungen().at(-1), [SCHREIBFEHLER_LOG, "Datenbank weg"]);
  await lauf.stoeren(false);
  return { ...lauf, ereignis };
}

test("Nach einem gescheiterten Absenken schreibt die laufende Instanz die Decke weder beim Auffrischen noch nach 30 Sekunden selbst", async (t) => {
  const lauf = await gescheiterterWechsel(t);
  const versucht = await lauf.versuche();
  const gemeldet = lauf.meldungen().length;

  assert.equal(await lauf.auffrischen(), true);
  t.mock.timers.tick(MEHR_ALS_ABSTAND_MS);
  await store.drainFlushes();
  assert.equal(await lauf.auffrischen(), true);

  assert.equal(await lauf.versuche(), versucht);
  assert.equal(lauf.meldungen().length, gemeldet);
  assert.deepEqual(await lauf.decken(), [BUSINESS]);
  assert.equal(lauf.rechnetMit(), STARTER);
});

test("Die erneute Zustellung an dieselbe Instanz schreibt die niedrigere Decke, danach gilt eine hoehere Zeile wieder", async (t) => {
  const lauf = await gescheiterterWechsel(t);

  assert.equal(await zustellen(lauf.hermes, lauf.ereignis), HTTP_OK);
  assert.deepEqual(await lauf.decken(), [STARTER]);

  await lauf.zweiteInstanzSetzt(BUSINESS);
  assert.equal(await lauf.auffrischen(), true);
  assert.equal(lauf.rechnetMit(), BUSINESS);
});

test("Eine gelesene niedrigere Zeile beendet die Sperre, danach gilt eine hoehere Zeile wieder", async (t) => {
  const lauf = await gescheiterterWechsel(t);

  await lauf.zweiteInstanzSetzt(NIEDRIGER);
  assert.equal(await lauf.auffrischen(), true);
  assert.equal(lauf.rechnetMit(), NIEDRIGER);

  await lauf.zweiteInstanzSetzt(BUSINESS);
  assert.equal(await lauf.auffrischen(), true);
  assert.equal(lauf.rechnetMit(), BUSINESS);
});
