import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";

const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const MS_JE_SEKUNDE = 1_000;
const STARTER_PREIS = "price_starter_stripe_suche";
const STRIPE_KONFIG = Object.freeze({
  paymentEnabled: true,
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: "price_business_stripe_suche",
  minutenJeTarif: KONTINGENT_JE_TARIF,
});
const PERIODENBEGINN = 1_893_456_000;
const PERIODENENDE = 1_896_134_400;
const ZEILE_SQL = `SELECT abo_zustand, stripe_plan_slug, stripe_subscription_id, stripe_payment_method_id, kyc_level, suspended_at
  FROM tenant WHERE id = $1`;
const KUNDENSUCHE = /WHERE\s+stripe_customer_id\s*=/i;
const ABO_LESEN = /^\s*SELECT\b[\s\S]*\babo_zustand\b[\s\S]*\bFROM\s+tenant\s+WHERE\s+id\s*=/i;
const ABO_SCHREIBEN = /^\s*UPDATE\s+tenant\s+SET\b/i;
const INDEX_SQL = "SELECT 1 FROM pg_indexes WHERE tablename = 'tenant' AND indexname = 'tenant_stripe_customer_idx'";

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

function stripeAbo({ id, kunde, status = "active", zahlungsart = null }) {
  return {
    id,
    object: "subscription",
    customer: kunde,
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: zahlungsart,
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
  const audits = [];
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
    config: { billing: STRIPE_KONFIG, server: { publicUrl: "https://hermes.stripe-suche.invalid" } },
    store: speicher,
    messaging: null,
    sendeAlarm: () => {},
    audit: (aktion, _req, detail) => audits.push(`${aktion} ${detail}`),
    billing: stripeAboAttrappe((kunde) => abos.filter((abo) => abo.customer === kunde)),
    accounts: { setStatus: async (tenant, status) => statusWechsel.push([tenant, status]) },
    sessions: { invalidateByTenant: async () => {} },
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    numberProvisioner: null,
    nummernFreigabe: null,
    auditStore: { record: async () => {} },
  });
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": signatur } }, res);
  return { ...antwort, audits, statusWechsel };
}

const fehlerausgabeMitschreiben = (t) => t.mock.method(console, "error", () => {});
const protokolliert = (fehlerausgabe, teil) =>
  fehlerausgabe.mock.calls.some(({ arguments: teile }) => teile.map(String).join(" ").includes(teil));

test("Stripe-Kundennummer von B gesetzt, nachdem A gestartet ist: die Meldung an A schreibt Abo, Tarif und Zahlart aus Stripe in die Zeile", async () => {
  const { tenant, kunde } = neuerName("nachher");
  await kundeEintragen(tenant, { kyc_level: "card" });
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));
  await b.setTenantStripe(tenant, { customerId: kunde });
  const abo = stripeAbo({ id: `sub_${kunde}`, kunde, zahlungsart: "pm_aus_dem_abo" });

  const antwort = await meldungAn(a, ereignis("evt_nachher", kunde), { abos: [abo] });

  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(antwort.koerper, { received: true });
  assert.ok(!antwort.audits.some((eintrag) => eintrag.includes("no_tenant")), `A kennt den Kunden, Audit: ${antwort.audits.join(" | ")}`);
  const danach = await zeile(tenant);
  assert.equal(danach.abo_zustand, "aktiv");
  assert.equal(danach.stripe_plan_slug, "starter");
  assert.equal(danach.stripe_subscription_id, abo.id);
  assert.equal(danach.stripe_payment_method_id, "pm_aus_dem_abo", "die Zahlart aus dem Abo ist am Kunden gebunden");
});

test("Kunde von B erst nach dem Start von A angelegt: eine Meldung aktiv an A schaltet ihn frei (kyc_level card, abo_zustand aktiv)", async () => {
  const a = await instanz(runnerFuer(gemeinsam));
  const { tenant, kunde } = neuerName("neu_aktiv");
  await kundeEintragen(tenant, { stripe_customer_id: kunde });

  const antwort = await meldungAn(a, ereignis("evt_neu_aktiv", kunde), { abos: [stripeAbo({ id: `sub_${kunde}`, kunde })] });

  assert.equal(antwort.status, HTTP_OK, "keine Wiederholungsschleife mit 503");
  assert.deepEqual(antwort.koerper, { received: true });
  const danach = await zeile(tenant);
  assert.equal(danach.kyc_level, "card");
  assert.equal(danach.abo_zustand, "aktiv");
  assert.deepEqual(antwort.statusWechsel, [[tenant, "active"]], "das Konto wird aktiviert");
});

test("Kunde von B erst nach dem Start von A angelegt: eine Meldung beendet an A sperrt ihn (suspended_at gesetzt)", async () => {
  const a = await instanz(runnerFuer(gemeinsam));
  const { tenant, kunde } = neuerName("neu_beendet");
  const aboKennung = `sub_${kunde}`;
  await kundeEintragen(tenant, { stripe_customer_id: kunde, stripe_subscription_id: aboKennung, abo_zustand: "aktiv", kyc_level: "card" });

  const antwort = await meldungAn(a, ereignis("evt_neu_beendet", kunde, "customer.subscription.deleted"), {
    abos: [stripeAbo({ id: aboKennung, kunde, status: "canceled" })],
  });

  assert.equal(antwort.status, HTTP_OK);
  const danach = await zeile(tenant);
  assert.equal(danach.abo_zustand, "beendet");
  assert.ok(danach.suspended_at, "suspended_at ist gesetzt");
  assert.deepEqual(antwort.statusWechsel, [[tenant, "suspended"]]);
});

async function suchabfragenFuerEineMeldung(kunde, tenant) {
  const abfragen = [];
  const a = await instanz(runnerFuer(gemeinsam, (text) => abfragen.push(text)));
  abfragen.length = 0;
  const antwort = await meldungAn(a, ereignis(`evt_zaehlen_${tenant}`, kunde), { abos: [stripeAbo({ id: `sub_${kunde}`, kunde })] });
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await zeile(tenant)).abo_zustand, "aktiv", "die Meldung ist angewendet");
  return abfragen.filter((text) => KUNDENSUCHE.test(text)).length;
}

test("Die Meldung findet den Kunden mit genau einer Abfrage nach der Kundennummer, bei 1 wie bei 50 Kunden mit Kundennummer", async () => {
  const erster = neuerName("zaehlen");
  await kundeEintragen(erster.tenant, { stripe_customer_id: erster.kunde });
  const beiEinem = await suchabfragenFuerEineMeldung(erster.kunde, erster.tenant);

  for (let i = 0; i < 49; i += 1) {
    const weiterer = neuerName("zaehlen_viele");
    await kundeEintragen(weiterer.tenant, { stripe_customer_id: weiterer.kunde });
  }
  const letzter = neuerName("zaehlen");
  await kundeEintragen(letzter.tenant, { stripe_customer_id: letzter.kunde });
  const beiFuenfzig = await suchabfragenFuerEineMeldung(letzter.kunde, letzter.tenant);

  assert.equal(beiEinem, 1, "eine Abfrage WHERE stripe_customer_id");
  assert.equal(beiFuenfzig, 1, "auch bei 50 Kunden genau eine Abfrage");
});

test("Auf tenant.stripe_customer_id liegt der Index tenant_stripe_customer_idx", async () => {
  const { rows } = await gemeinsam.query(INDEX_SQL);

  assert.equal(rows.length, 1);
});

test("Zwei Zeilen mit derselben Kundennummer: Hermes wendet nichts an, protokolliert Kundennummer mehrfach und antwortet 503", async (t) => {
  const fehlerausgabe = fehlerausgabeMitschreiben(t);
  const { kunde } = neuerName("doppelt");
  const erster = neuerName("doppelt_eins").tenant;
  const zweiter = neuerName("doppelt_zwei").tenant;
  await kundeEintragen(erster, { stripe_customer_id: kunde });
  await kundeEintragen(zweiter, { stripe_customer_id: kunde });
  const a = await instanz(runnerFuer(gemeinsam));

  const antwort = await meldungAn(a, ereignis("evt_doppelt", kunde), { abos: [stripeAbo({ id: `sub_${kunde}`, kunde })] });

  assert.equal(antwort.status, HTTP_UNAVAILABLE);
  assert.deepEqual(antwort.koerper, { error: "event_not_applied" });
  assert.ok(protokolliert(fehlerausgabe, "Kundennummer mehrfach"), "das Log nennt die doppelte Kundennummer");
  assert.equal((await zeile(erster)).abo_zustand, null);
  assert.equal((await zeile(zweiter)).abo_zustand, null);
  assert.deepEqual(antwort.statusWechsel, [], "kein Konto wird aktiviert");
});

test("Ist das Abo des Kunden nicht lesbar, antwortet die Meldung 503 und abo_zustand bleibt unverändert", async (t) => {
  fehlerausgabeMitschreiben(t);
  const { tenant, kunde } = neuerName("lesen_kaputt");
  await kundeEintragen(tenant, { stripe_customer_id: kunde, abo_zustand: "zahlung_offen" });
  const zustand = { kaputt: false };
  const a = await instanz(
    runnerFuer(gemeinsam, (text) => {
      if (zustand.kaputt && ABO_LESEN.test(text)) throw new Error("Datenbank weg");
    }),
  );

  zustand.kaputt = true;
  const antwort = await meldungAn(a, ereignis("evt_lesen_kaputt", kunde), { abos: [stripeAbo({ id: `sub_${kunde}`, kunde })] });
  zustand.kaputt = false;

  assert.equal(antwort.status, HTTP_UNAVAILABLE, "Stripe stellt die Meldung erneut zu");
  assert.deepEqual(antwort.koerper, { error: "event_not_applied" });
  assert.equal((await zeile(tenant)).abo_zustand, "zahlung_offen");
  assert.deepEqual(antwort.statusWechsel, []);
});

for (const { stripeStatus, art, vorher, nachher } of [
  { stripeStatus: "active", art: "customer.subscription.updated", vorher: "zahlung_offen", nachher: "aktiv" },
  { stripeStatus: "paused", art: "customer.subscription.paused", vorher: "aktiv", nachher: "zahlung_offen" },
]) {
  test(`Meldet Stripe ${stripeStatus} und scheitert das Schreiben des Abos eines Kunden, den B angelegt hat, antwortet die Meldung 503; nach der erneuten Zustellung steht ${nachher}`, async (t) => {
    fehlerausgabeMitschreiben(t);
    const { tenant, kunde } = neuerName("schreiben_kaputt");
    const zustand = { kaputt: false };
    const a = await instanz(
      runnerFuer(gemeinsam, (text) => {
        if (zustand.kaputt && ABO_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
      }),
    );
    const aboKennung = `sub_${kunde}`;
    await kundeEintragen(tenant, { stripe_customer_id: kunde, stripe_subscription_id: aboKennung, abo_zustand: vorher });
    const abos = [stripeAbo({ id: aboKennung, kunde, status: stripeStatus })];
    const meldung = ereignis(`evt_schreiben_kaputt_${stripeStatus}`, kunde, art);

    zustand.kaputt = true;
    const antwort = await meldungAn(a, meldung, { abos });
    zustand.kaputt = false;

    assert.equal(antwort.status, HTTP_UNAVAILABLE);
    assert.deepEqual(antwort.koerper, { error: "event_not_applied" });
    assert.equal((await zeile(tenant)).abo_zustand, vorher);

    const erneut = await meldungAn(a, meldung, { abos });
    assert.equal(erneut.status, HTTP_OK);
    assert.equal((await zeile(tenant)).abo_zustand, nachher);
  });
}
