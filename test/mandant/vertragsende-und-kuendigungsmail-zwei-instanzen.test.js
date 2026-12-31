import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { runContractEndCleanupSweep } from "../../src/billing/eingang.ts";
import { nummernFreigabe } from "../../src/nummern/eingang.ts";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeRouteMitVerarbeitung } from "../gemeinsam/stripe-route-mit-verarbeitung.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";

const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const STARTER_PREIS = "price_starter_vertragsende";
const STRIPE_KONFIG = Object.freeze({
  paymentEnabled: true,
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: "price_business_vertragsende",
  minutenJeTarif: KONTINGENT_JE_TARIF,
});
const KONFIG = Object.freeze({
  billing: STRIPE_KONFIG,
  server: { publicUrl: "https://hermes.vertragsende.invalid" },
});
const PERIODENBEGINN = 1_893_456_000;
const PERIODENENDE = 1_896_134_400;
const VERMERKE_SQL = "SELECT number_release_pending FROM tenant WHERE id = $1";
const KUENDIGUNG_ZEILEN_SQL = "SELECT * FROM kundenmail WHERE tenant_id = $1 AND thema = 'kuendigung' ORDER BY id";
const vermerkImSet = (spalte) => new RegExp(`^\\s*UPDATE\\s+tenant\\s+SET\\b(?:(?!\\bWHERE\\b)[\\s\\S])*\\b${spalte}\\s*=`, "i");
const KUENDIGUNG_VORMERKEN = /^\s*INSERT\s+INTO\s+kundenmail\b/i;
const FREIGABE_VERMERK_SCHREIBEN = vermerkImSet("number_release_pending");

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
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await testdatenbankAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

function neuerName(art) {
  laufendeNummer += 1;
  return { tenant: `t_${art}_${laufendeNummer}`, kunde: `cus_${art}_${laufendeNummer}` };
}

const mailAdresse = (tenant) => `${tenant}@vertragsende.invalid`;

async function kundeEintragen(tenant, kunde, spalten = {}) {
  const alle = {
    stripe_customer_id: kunde,
    stripe_subscription_id: `sub_${kunde}`,
    stripe_plan_slug: "starter",
    abo_zustand: "aktiv",
    kyc_level: "card",
    ...spalten,
  };
  const namen = Object.keys(alle);
  const liste = ["id", "status", "owner_name", "first_name", ...namen].join(", ");
  const platzhalter = ["$1", "'active'", "'Kunde Test'", "'Kunde'", ...namen.map((_, i) => `$${i + 2}`)].join(", ");
  await gemeinsam.query(`INSERT INTO tenant (${liste}) VALUES (${platzhalter})`, [tenant, ...Object.values(alle)]);
}

async function nummerEintragen(tenant) {
  const id = `num_${tenant}`;
  await gemeinsam.query("BEGIN");
  await gemeinsam.query(`SELECT set_config('app.current_tenant', $1, true)`, [tenant]);
  await gemeinsam.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
    [id, tenant, `+49305550${String(laufendeNummer).padStart(5, "0")}`, `pnum_${tenant}`],
  );
  await gemeinsam.query("COMMIT");
  return { id, anbieterId: `pnum_${tenant}` };
}

const vermerke = async (tenant) => (await gemeinsam.query(VERMERKE_SQL, [tenant])).rows[0];
async function kuendigungsZeilen(tenant) {
  await gemeinsam.query("BEGIN");
  await gemeinsam.query("SELECT set_config('app.current_tenant', $1, true)", [tenant]);
  const { rows } = await gemeinsam.query(KUENDIGUNG_ZEILEN_SQL, [tenant]);
  await gemeinsam.query("COMMIT");
  return rows;
}

function stripeAbo({ kunde, status = "active", kuendigungZumEnde = false }) {
  const id = `sub_${kunde}`;
  return {
    id,
    object: "subscription",
    customer: kunde,
    status,
    cancel_at_period_end: kuendigungZumEnde,
    cancel_at: null,
    default_payment_method: null,
    metadata: { sprache: "de" },
    items: {
      object: "list",
      data: [{ id: `si_${id}`, price: { id: STARTER_PREIS }, current_period_start: PERIODENBEGINN, current_period_end: PERIODENENDE }],
    },
  };
}

function signiert(meldung) {
  const rumpf = JSON.stringify(meldung);
  const zeit = Math.floor(jetztMs() / MS_JE_SEKUNDE);
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return { rumpf, signatur: `t=${zeit},v1=${pruefsumme}` };
}

const konten = {
  accountByTenant: async (tenant) => ({ sub: `sub-${tenant}`, email: mailAdresse(tenant) }),
  setStatus: async () => {},
};

async function meldungAn(speicher, { kunde, type, abo }) {
  const meldung = {
    id: `evt_${kunde}_${type}_${crypto.randomUUID()}`,
    type,
    created: Math.floor(jetztMs() / MS_JE_SEKUNDE),
    data: { object: { object: "subscription", id: `sub_${kunde}`, customer: kunde } },
  };
  const { rumpf, signatur } = signiert(meldung);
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
  const { route, eineMinuteVergeht } = stripeRouteMitVerarbeitung({
    mandantFuerStripeKunde: (kunde) => speicher.findTenantByCustomer(kunde),
    config: KONFIG,
    store: speicher,
    messaging: null,
    sendeAlarm: () => {},
    audit: () => {},
    billing: stripeAboAttrappe((k) => (k === kunde ? [abo] : [])),
    accounts: konten,
    sessions: { invalidateByTenant: async () => {} },
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    mailer: null,
    numberProvisioner: null,
    nummernFreigabe: null,
    auditStore: { record: async () => {} },
  });
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": signatur } }, res);
  return { ...antwort, eineMinuteVergeht };
}

const kuendigungZumEnde = (kunde) =>
  ({ kunde, type: "customer.subscription.updated", abo: stripeAbo({ kunde, kuendigungZumEnde: true }) });
const vertragsende = (kunde) =>
  ({ kunde, type: "customer.subscription.deleted", abo: stripeAbo({ kunde, status: "canceled" }) });

const STUMM = { log: () => {}, warn: () => {}, error: () => {} };

function anbieterNummern() {
  const freigegeben = [];
  return { freigegeben, releaseNumber: async (anbieterId) => void freigegeben.push(anbieterId) };
}

const vertragsendeLauf = (speicher, provisioner) =>
  runContractEndCleanupSweep({
    store: speicher,
    numberProvisioner: provisioner,
    nummernFreigabe,
    auditStore: { record: async () => {} },
    logger: STUMM,
  });

const fehlerausgabeStumm = (t) => {
  for (const art of ["error", "warn", "log"]) t.mock.method(console, art, () => {});
};

test("Kündigung an A, dieselbe Kündigung danach an B: in der gemeinsamen Ausgangsliste liegt genau eine freigegebene Kündigungsbestätigung", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("kuendigung");
  await kundeEintragen(tenant, kunde);
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));

  assert.equal((await meldungAn(a, kuendigungZumEnde(kunde))).status, HTTP_OK);
  assert.equal((await meldungAn(b, kuendigungZumEnde(kunde))).status, HTTP_OK);
  assert.equal((await meldungAn(a, kuendigungZumEnde(kunde))).status, HTTP_OK);

  const zeilen = await kuendigungsZeilen(tenant);
  assert.equal(zeilen.length, 1, `genau eine Kündigungsbestätigung in der Ausgangsliste: ${JSON.stringify(zeilen.map((zeile) => zeile.anlass))}`);
  assert.ok(zeilen[0].freigegeben_at, "die Bestätigung ist zum Versand freigegeben");
});

test("Kündigung und Freischaltung in derselben Meldung an A: genau eine freigegebene Kündigungsbestätigung, auch nach einer weiteren Meldung an B", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("kuendigung_aktiv");
  await kundeEintragen(tenant, kunde, { abo_zustand: "zahlung_offen", kyc_level: null });
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));

  assert.equal((await meldungAn(a, kuendigungZumEnde(kunde))).status, HTTP_OK);
  assert.equal((await meldungAn(b, kuendigungZumEnde(kunde))).status, HTTP_OK);

  const zeilen = await kuendigungsZeilen(tenant);
  assert.equal(zeilen.length, 1, "die Bestätigung liegt genau einmal in der Ausgangsliste");
  assert.ok(zeilen[0].freigegeben_at, "die Bestätigung ist zum Versand freigegeben");
});

test("Vertragsende an A ohne Nummern-Freigabe: der Vertragsende-Lauf auf B gibt die Nummer beim Anbieter frei und setzt den Vermerk zurück", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("vertragsende");
  await kundeEintragen(tenant, kunde);
  const nummer = await nummerEintragen(tenant);
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));

  assert.equal((await meldungAn(a, vertragsende(kunde))).status, HTTP_OK);
  assert.equal((await vermerke(tenant)).number_release_pending, true, "A vermerkt die offene Freigabe in der Datenbank");

  const anbieter = anbieterNummern();
  await vertragsendeLauf(b, anbieter);

  assert.deepEqual(anbieter.freigegeben.filter((id) => id === nummer.anbieterId), [nummer.anbieterId], "B gibt die Nummer des Kunden beim Anbieter frei");
  assert.equal((await vermerke(tenant)).number_release_pending, false, "nach der Freigabe ist der Vermerk in der Datenbank erledigt");
});

test("Vertragsende-Lauf: der Lauf erledigt alle drei offenen Kunden, die B beim Start nicht kannte", async (t) => {
  fehlerausgabeStumm(t);
  const b = await instanz(runnerFuer(gemeinsam));
  const offene = [neuerName("offen"), neuerName("offen"), neuerName("offen")];
  for (const { tenant, kunde } of offene) await kundeEintragen(tenant, kunde, { abo_zustand: "beendet", number_release_pending: true });

  await vertragsendeLauf(b, anbieterNummern());

  const nachher = await Promise.all(offene.map(({ tenant }) => vermerke(tenant)));
  assert.deepEqual(nachher.map((zeile) => zeile.number_release_pending), [false, false, false]);
});

async function webhookMitKaputtemVermerk(muster, kunde, meldung) {
  const zustand = { kaputt: false, getroffen: 0 };
  const a = await instanz(
    runnerFuer(gemeinsam, (text) => {
      if (!zustand.kaputt || !muster.test(text)) return;
      zustand.getroffen += 1;
      throw new Error("Datenbank weg");
    }),
  );
  zustand.kaputt = true;
  const antwort = await meldungAn(a, meldung(kunde));
  await Promise.allSettled([a.schreibvorgaengeAbwarten()]);
  zustand.kaputt = false;
  assert.ok(zustand.getroffen > 0, "Testaufbau: das Schreiben des Vermerks wurde versucht und ist gescheitert");
  return antwort;
}

test("Scheitert das Vormerken der Kündigungsbestätigung in der Ausgangsliste, holt Hermes es eine Minute später selbst nach, und die Bestätigung liegt genau einmal vor", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("kuendigungsmail_kaputt");
  await kundeEintragen(tenant, kunde);
  const antwort = await webhookMitKaputtemVermerk(KUENDIGUNG_VORMERKEN, kunde, kuendigungZumEnde);

  assert.equal(antwort.status, HTTP_OK, "die Meldung ist gespeichert, Stripe muss sie nicht erneut zustellen");
  assert.deepEqual(await kuendigungsZeilen(tenant), [], "nach dem gescheiterten Versuch liegt noch keine Bestätigung vor");

  await antwort.eineMinuteVergeht();
  const zeilen = await kuendigungsZeilen(tenant);
  assert.equal(zeilen.length, 1, "nach dem nächsten Versuch von Hermes liegt die Bestätigung genau einmal in der Ausgangsliste");
  assert.ok(zeilen[0].freigegeben_at, "die Bestätigung ist zum Versand freigegeben");
});

test("Scheitert beim Vertragsende das Schreiben des Freigabe-Vermerks, holt Hermes ihn eine Minute später selbst nach, und der Lauf auf B gibt die Nummer frei", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("freigabe_vermerk_kaputt");
  await kundeEintragen(tenant, kunde);
  const nummer = await nummerEintragen(tenant);
  const antwort = await webhookMitKaputtemVermerk(FREIGABE_VERMERK_SCHREIBEN, kunde, vertragsende);
  const b = await instanz(runnerFuer(gemeinsam));

  assert.equal(antwort.status, HTTP_OK, "die Meldung ist gespeichert, Stripe muss sie nicht erneut zustellen");

  await antwort.eineMinuteVergeht();
  assert.equal((await vermerke(tenant)).number_release_pending, true, "der nächste Versuch von Hermes vermerkt die offene Freigabe in der Datenbank");

  const anbieter = anbieterNummern();
  await vertragsendeLauf(b, anbieter);
  assert.deepEqual(anbieter.freigegeben.filter((id) => id === nummer.anbieterId), [nummer.anbieterId], "die Nummer des Kunden wird beim Anbieter freigegeben");
  assert.equal((await vermerke(tenant)).number_release_pending, false, "nach der Freigabe ist der Vermerk in der Datenbank erledigt");
});

test("Vertragsende-Lauf: ist das Abo eines offenen Kunden nicht lesbar, gibt der Lauf die Nummer eines anderen offenen Kunden trotzdem frei", async (t) => {
  fehlerausgabeStumm(t);
  const kaputt = neuerName("abo_unlesbar");
  const heil = neuerName("abo_lesbar");
  await kundeEintragen(kaputt.tenant, kaputt.kunde, { abo_zustand: "beendet", number_release_pending: true });
  await kundeEintragen(heil.tenant, heil.kunde, { abo_zustand: "beendet", number_release_pending: true });
  const nummer = await nummerEintragen(heil.tenant);
  const b = await instanz(runnerFuer(gemeinsam));
  await gemeinsam.query("UPDATE tenant SET number_release_pending = true WHERE id = ANY($1)", [[kaputt.tenant, heil.tenant]]);

  const anbieter = anbieterNummern();
  const stoerung = await stoereDatenbank(t, (text) => gemeinsam.query(text), {
    tabelle: "tenant",
    bei: "lesen",
    wenn: `gelesen.id = '${kaputt.tenant}' AND current_setting('app.current_tenant', true) = '${kaputt.tenant}'`,
  });
  await vertragsendeLauf(b, anbieter);
  await stoerung.beheben();

  assert.ok(anbieter.freigegeben.includes(nummer.anbieterId), "die Nummer des lesbaren Kunden wird freigegeben");
  assert.equal((await vermerke(heil.tenant)).number_release_pending, false);
  assert.equal((await vermerke(kaputt.tenant)).number_release_pending, true, "beim unlesbaren Kunden bleibt der Vermerk für den nächsten Lauf");
});
