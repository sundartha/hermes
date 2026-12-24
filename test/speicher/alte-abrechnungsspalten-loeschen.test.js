import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { postgresAenderungen, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { adresseFuer, echteDatenbank, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, TELNYX_KAUF_ECHT_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BASIS_ENV, HTTP_OK, aufbau, rufe } from "../helpers/ausgehende-sperren.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { PLAN_PRICE_BOOT_ENV, ensureOwnerNumber, seedCall, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { migrationenStarten, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const MS_JE_SEKUNDE = 1_000;
const TAG_S = 86_400;
const BESTELL_PFAD = "/v2/number_orders";
const MIGRATION = "_alte_abrechnungsspalten_loeschen";
const ZEITPUNKT = "'2026-11-01T00:00:00.000Z'";
const ALTE_SPALTEN = Object.freeze([
  { tabelle: "tenant", spalte: "stripe_activation_pending", typ: "BOOLEAN", wert: "true" },
  { tabelle: "tenant", spalte: "stripe_billing_hold", typ: "TEXT", wert: "'payment_failed'" },
  { tabelle: "tenant", spalte: "stripe_billing_hold_due_at", typ: "TEXT", wert: ZEITPUNKT },
  { tabelle: "tenant", spalte: "stripe_period_credit_revoked", typ: "BOOLEAN", wert: "true" },
  { tabelle: "tenant", spalte: "workos_delete_pending", typ: "BOOLEAN", wert: "true" },
  { tabelle: "tenant", spalte: "stripe_number_setup_fee_exempt", typ: "BOOLEAN", wert: "true" },
  { tabelle: "usage", spalte: "budget_period_key", typ: "TEXT", wert: ZEITPUNKT },
  { tabelle: "usage", spalte: "budget_period_baseline_cents", typ: "BIGINT NOT NULL DEFAULT 0", wert: "500" },
  { tabelle: "usage", spalte: "cost_correction_micro_cents_rem", typ: "BIGINT NOT NULL DEFAULT 0", wert: "42" },
  { tabelle: "usage_event", spalte: "meter_schluessel", typ: "TEXT", wert: "'alter_schluessel'" },
  { tabelle: "usage_event", spalte: "meter_vorgemerkt_am", typ: "TIMESTAMPTZ", wert: ZEITPUNKT },
  { tabelle: "call", spalte: "estimated_cost_spend_month_key", typ: "TEXT", wert: "'2026-11'" },
  { tabelle: "call", spalte: "estimated_cost_period_key", typ: "TEXT", wert: ZEITPUNKT },
  { tabelle: "call", spalte: "frist_reserve_at", typ: "TIMESTAMPTZ", wert: ZEITPUNKT },
  { tabelle: "call", spalte: "frist_reserve_lease_bis", typ: "TIMESTAMPTZ", wert: ZEITPUNKT },
  { tabelle: "call", spalte: "frist_reserve_versuche", typ: "BIGINT NOT NULL DEFAULT 0", wert: "3" },
  { tabelle: "number", spalte: "payment_intent_id", typ: "TEXT", wert: "'pi_alt'" },
]);
const STAND_VOR_DEM_LOESCHEN = Object.freeze([
  ...ALTE_SPALTEN.flatMap(({ tabelle, spalte, typ, wert }) => [
    { text: `ALTER TABLE ${tabelle} ADD COLUMN IF NOT EXISTS ${spalte} ${typ}` },
    { text: `UPDATE ${tabelle} SET ${spalte} = ${wert}` },
  ]),
  { text: "DELETE FROM schema_migrations WHERE right(name, length($1)) = $1", werte: [MIGRATION] },
]);
const NAMEN_DER_SPALTEN = Object.freeze(ALTE_SPALTEN.map(({ tabelle, spalte }) => `${tabelle}.${spalte}`));
const ALLE_SPALTEN_SQL = `SELECT table_name, column_name, data_type FROM information_schema.columns
  WHERE table_schema = 'public' ORDER BY table_name, column_name`;
const MIGRATIONEN_SQL = "SELECT version::text AS version, name, checksum FROM schema_migrations ORDER BY schema_migrations.version";
const SPALTEN_SQL = `SELECT table_name || '.' || column_name AS spalte FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name || '.' || column_name = ANY($1::text[])`;
const ABO_SQL = `SELECT status, abo_zustand, stripe_subscription_id, stripe_plan_slug,
  stripe_current_period_start::float8 AS beginn, stripe_current_period_end::float8 AS ende FROM tenant WHERE id = $1`;

const BESTAND = Object.freeze({ name: "bestand", stripe: "cus_bestand", abo: "sub_bestand", nummer: "+4930111222310" });
const NEU = Object.freeze({ name: "neu", stripe: "cus_neu", abo: "sub_neu" });
const ALTER_ANRUF = Object.freeze({ id: "call_bestand", status: "completed", startedAt: "2026-11-01T10:00:00.000Z", endedAt: "2026-11-01T10:02:00.000Z" });
const ALTE_MINUTEN_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ('ue_bestand', $1, $2, 'voice_minutes', 2, 40, $3, true)`;
const ALTER_ANRUF_SQL = `SELECT c.status, c.started_at, c.ended_at, e.quantity::int AS minuten, e.cost_cents::int AS cent, e.stripe_meter_sent AS gemeldet
  FROM call c JOIN usage_event e ON e.call_id = c.id WHERE c.id = $1`;
const VERBRAUCH = Object.freeze({ inputTokens: 1200, outputTokens: 340, calls: 7 });

const mandant = (kunde) => `t-${kunde.name}`;

function stripeAttrappe() {
  const abos = new Map();
  return {
    melde: (kunde, { preis, beginn, ende }) =>
      abos.set(kunde.stripe, {
        id: kunde.abo,
        object: "subscription",
        customer: kunde.stripe,
        status: "active",
        cancel_at_period_end: false,
        default_payment_method: null,
        latest_invoice: { total: 0 },
        items: { object: "list", data: [{ id: `si_${kunde.abo}`, price: { id: preis }, current_period_start: beginn, current_period_end: ende }] },
      }),
    antworte({ req, res }) {
      const adresse = new URL(req.url, "http://stripe.invalid");
      const abo = [...abos.values()].find(({ id }) => adresse.pathname === `/v1/subscriptions/${id}`);
      const liste = { object: "list", data: [abos.get(adresse.searchParams.get("customer"))].filter(Boolean), has_more: false };
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify(abo ?? liste));
    },
  };
}

const EINKAUF_UMGEBUNG = Object.freeze({
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "US",
  GEO_ENABLED: "false",
  MAX_NUMBERS: "10",
  MAX_NUMBERS_PER_TENANT: "1",
  TELNYX_API_KEY: TELNYX_KAUF_ECHT_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "conn_alte_spalten",
});

const alsTestdatenbank = (verbindung) => {
  const db = {
    query: (text, werte) => verbindung.query(text, werte),
    exec: (text) => verbindung.query(text),
    close: async () => {},
  };
  const transaction = async (arbeit) => {
    await db.exec("BEGIN");
    return arbeit({ ...db, rollback: () => db.exec("ROLLBACK") });
  };
  return { ...db, transaction };
};

async function bestandAnlegen(db, seed, vorStart) {
  await mitVerbindung(db.adresse, (alsHermes) => migrationenStarten(alsTestdatenbank(alsHermes)));
  await mitVerbindung(db.verwaltung, async (verwaltung) => {
    await saeeBestand(alsTestdatenbank(verwaltung), seed);
    for (const { text, werte } of vorStart) await verwaltung.query(text, werte);
  });
}

async function starten(t, { kunde, zeile, usage = {}, calls = [], vorStart = [], env = {} }) {
  const mitRolle = await echteDatenbankMitRolle(t);
  if (!mitRolle) return null;
  const db = { ...mitRolle, verwaltung: adresseFuer(process.env[POSTGRES_VARIABLE], new URL(mitRolle.adresse).pathname.slice(1)) };
  const abos = stripeAttrappe();
  const stripe = await starteAnbieterServer(abos.antworte);
  t.after(() => stripe.close());
  const { tenants, numbers, profiles } = aufbau([{ name: kunde.name, ...zeile }]);
  await bestandAnlegen(db, ensureOwnerNumber({ ...seedState({ tenants, numbers, profiles, calls }), usage }), [...vorStart, ...STAND_VOR_DEM_LOESCHEN]);
  const umgebung = {
    ...BASIS_ENV,
    ...vorspannMandantenUmgebung(tenants.map(({ id }) => id)),
    SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    PAYMENT_ENABLED: "true",
    STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
    STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
    STRIPE_API_BASE: stripe.url,
    ...PLAN_PRICE_BOOT_ENV,
    ...env,
  };
  const aenderungen = await postgresAenderungen(t, db.adresse);
  const srv = await hermesAuf(t, { ...db, aenderungen }, umgebung);
  const jetzt = await serverSekunden(srv);
  const { rows } = await srv.sql(SPALTEN_SQL, [NAMEN_DER_SPALTEN]);
  assert.deepEqual(rows.map(({ spalte }) => spalte), [], "der Start löscht die alten Abrechnungsspalten samt Werten");
  return { srv, abos, periode: { beginn: jetzt - TAG_S, ende: jetzt + TAG_S } };
}

async function hermesAuf(t, db, umgebung) {
  const srv = await starteHermesAufEchtemPostgres(db.adresse, umgebung);
  t.after(() => srv.stop());
  return {
    localUrl: srv.localUrl,
    sql: (text, werte) => mitVerbindung(db.verwaltung, (verwaltung) => verwaltung.query(text, werte)),
    bis: (bedingung) => warteBis(t, { quellen: [db.aenderungen, srv.ereignisse], kind: srv.child, ausgabe: () => srv.stdout }, bedingung),
    neustart: async () => {
      await srv.stop();
      return hermesAuf(t, db, umgebung);
    },
  };
}

async function serverSekunden(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
  assert.equal(antwort.status, HTTP_OK, "/healthz antwortet mit 200");
  return Math.floor(Date.parse(antwort.headers.get("date")) / MS_JE_SEKUNDE);
}

async function meldeAboGeaendert(srv, kunde) {
  const zeit = await serverSekunden(srv);
  const rumpf = JSON.stringify({
    id: `evt_${kunde.name}`,
    type: "customer.subscription.updated",
    created: zeit,
    data: { object: { id: kunde.abo, object: "subscription", customer: kunde.stripe, status: "active" } },
  });
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const antwort = await abrufMitFrist(`${srv.localUrl}/webhooks/stripe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${zeit},v1=${pruefsumme}` },
    body: rumpf,
  });
  assert.equal(antwort.status, HTTP_OK, "die Stripe-Meldung wird angenommen");
}

async function kundensicht(srv, kunde) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: { "X-Internal-Identity": `sub-${kunde.name}` } });
  const { usage, agent } = await antwort.json();
  assert.equal(antwort.status, HTTP_OK);
  return {
    verbrauch: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, calls: usage.calls },
    nummer: { number: agent.number, status: agent.numberStatus },
  };
}

function bestellteRufnummer({ body }) {
  const [{ phone_number: rufnummer }] = JSON.parse(body).phone_numbers;
  return rufnummer;
}

const aboZeile = async (srv, kunde) => (await srv.sql(ABO_SQL, [mandant(kunde)])).rows[0];

test(
  "Hermes startet mit gefüllten alten Abrechnungsspalten und löscht sie, Zustand, Tarif, Nummer, Verbrauch und Anrufe eines Bestandskunden bleiben und werden weiter geschrieben",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const bereit = await starten(t, {
      kunde: BESTAND,
      zeile: { nr: BESTAND.nummer, tenant: { stripeCustomerId: BESTAND.stripe, stripeSubscriptionId: BESTAND.abo, stripePlanSlug: "starter" } },
      usage: { [mandant(BESTAND)]: VERBRAUCH },
      calls: [seedCall({ ...ALTER_ANRUF, tenantId: mandant(BESTAND) })],
      vorStart: [
        { text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1", werte: [mandant(BESTAND)] },
        { text: ALTE_MINUTEN_SQL, werte: [mandant(BESTAND), ALTER_ANRUF.id, ALTER_ANRUF.endedAt] },
      ],
    });
    if (!bereit) return;
    const { srv, abos, periode } = bereit;
    const nummer = { number: BESTAND.nummer, status: "active" };
    assert.deepEqual(await kundensicht(srv, BESTAND), { verbrauch: VERBRAUCH, nummer }, "Verbrauch und Nummer sind unverändert");
    const starterAbo = { status: "active", abo_zustand: "aktiv", stripe_subscription_id: BESTAND.abo, stripe_plan_slug: "starter", beginn: null, ende: null };
    assert.deepEqual(await aboZeile(srv, BESTAND), starterAbo, "Zustand und Tarif sind unverändert");
    assert.deepEqual(
      (await srv.sql(ALTER_ANRUF_SQL, [ALTER_ANRUF.id])).rows,
      [{ status: "completed", started_at: ALTER_ANRUF.startedAt, ended_at: ALTER_ANRUF.endedAt, minuten: 2, cent: 40, gemeldet: true }],
      "der frühere Anruf und seine abgerechneten Minuten sind unverändert",
    );

    abos.melde(BESTAND, { preis: PLAN_PRICE_BOOT_ENV.STRIPE_BUSINESS_PRICE_ID, ...periode });
    await meldeAboGeaendert(srv, BESTAND);
    const businessAbo = { status: "active", abo_zustand: "aktiv", stripe_subscription_id: BESTAND.abo, stripe_plan_slug: "business", ...periode };
    assert.deepEqual(await aboZeile(srv, BESTAND), businessAbo, "der Tarifwechsel aus Stripe steht in der Datenbank");

    const anruf = await rufe(srv, BESTAND.name);
    assert.equal(anruf.status, HTTP_OK, `der Kunde kann anrufen: ${JSON.stringify(anruf.body)}`);
    const nachAnruf = { verbrauch: { ...VERBRAUCH, calls: VERBRAUCH.calls + 1 }, nummer };
    assert.deepEqual(await kundensicht(srv, BESTAND), nachAnruf, "der Anruf wird zum bisherigen Verbrauch gezählt");

    const neu = await srv.neustart();
    assert.deepEqual(await kundensicht(neu, BESTAND), nachAnruf, "Verbrauch und Nummer überstehen den Neustart");
    assert.deepEqual(await aboZeile(neu, BESTAND), businessAbo, "das Abo übersteht den Neustart");
  },
);

test(
  "Nach dem Löschen der alten Abrechnungsspalten bekommt ein neuer Kunde nach dem Abo genau eine Nummer, und sie übersteht den Neustart",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const telnyx = await startTelnyxProvisioningMock();
    t.after(() => telnyx.close());
    const bereit = await starten(t, {
      kunde: NEU,
      zeile: { nr: null, tenant: { status: "suspended", kycLevel: "none", country: "US", stripeCustomerId: NEU.stripe } },
      env: { ...EINKAUF_UMGEBUNG, TELNYX_API_BASE: telnyx.url },
    });
    if (!bereit) return;
    const { srv, abos, periode } = bereit;

    abos.melde(NEU, { preis: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID, ...periode });
    await meldeAboGeaendert(srv, NEU);
    await srv.bis(async () => (await kundensicht(srv, NEU)).nummer.status === "active");

    const bestellt = telnyx.requests.filter(({ method, path }) => method === "POST" && path === BESTELL_PFAD);
    assert.equal(bestellt.length, 1, "genau eine Bestellung bei Telnyx");
    const gekauft = { number: bestellteRufnummer(bestellt[0]), status: "active" };
    assert.deepEqual((await kundensicht(srv, NEU)).nummer, gekauft, "der Kunde sieht die bestellte Nummer");
    assert.deepEqual((await kundensicht(await srv.neustart(), NEU)).nummer, gekauft, "die gekaufte Nummer übersteht den Neustart");
  },
);

async function einmalStarten(adresse) {
  const prozess = await starteHermesAufEchtemPostgres(adresse, {
    HERMES_DEPLOY_TOKEN: "alte-abrechnungsspalten-deploy-token-mindestens-32",
  });
  try {
    assert.equal((await abrufMitFrist(`${prozess.localUrl}/healthz`)).status, HTTP_OK, "/healthz antwortet mit 200");
  } finally {
    await prozess.stop();
  }
}

test(
  "Eine leere Datenbank startet ohne die alten Abrechnungsspalten, und ein zweiter Start ändert weder Schema noch Migrationsliste",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    await einmalStarten(db.adresse);
    const verbindung = await db.verbinden();
    const lesen = async (sql) => (await verbindung.query(sql)).rows;
    const stand = async () => ({ spalten: await lesen(ALLE_SPALTEN_SQL), migrationen: await lesen(MIGRATIONEN_SQL) });
    const erster = await stand();
    const vorhanden = erster.spalten.map((zeile) => `${zeile.table_name}.${zeile.column_name}`);
    assert.deepEqual(NAMEN_DER_SPALTEN.filter((name) => vorhanden.includes(name)), [], "die alten Abrechnungsspalten fehlen");

    await einmalStarten(db.adresse);

    assert.deepEqual(await stand(), erster, "der zweite Start ändert nichts");
  },
);
