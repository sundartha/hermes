import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { runCancellationMailSweep, runContractEndCleanupSweep } from "../../src/billing/eingang.ts";
import { nummernFreigabe } from "../../src/nummern/eingang.ts";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const MS_JE_SEKUNDE = 1_000;
const STARTER_PREIS = "price_starter_vertragsende";
const STRIPE_KONFIG = Object.freeze({
  paymentEnabled: true,
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: "price_business_vertragsende",
});
const KONFIG = Object.freeze({
  billing: STRIPE_KONFIG,
  server: { publicUrl: "https://hermes.vertragsende.invalid" },
});
const PERIODENBEGINN = 1_893_456_000;
const PERIODENENDE = 1_896_134_400;
const OFFENE_KUENDIGUNGSMAIL_SQL =
  "UPDATE tenant SET cancellation_mail_pending = true, cancellation_mail_received_at = now(), stripe_cancel_at_period_end = true WHERE id = $1";
const VERMERKE_SQL = "SELECT cancellation_mail_pending, number_release_pending FROM tenant WHERE id = $1";
const VERMERK_IN_WHERE = /\bFROM\s+tenant\b[\s\S]*\bWHERE\b[\s\S]*\b(cancellation_mail_pending|number_release_pending)\b/i;
const vermerkImSet = (spalte) => new RegExp(`^\\s*UPDATE\\s+tenant\\s+SET\\b(?:(?!\\bWHERE\\b)[\\s\\S])*\\b${spalte}\\s*=`, "i");
const KUENDIGUNGSMAIL_SCHREIBEN = vermerkImSet("cancellation_mail_pending");
const FREIGABE_VERMERK_SCHREIBEN = vermerkImSet("number_release_pending");
const ABO_LESEN = /^\s*SELECT\b[\s\S]*\babo_zustand\b[\s\S]*\bFROM\s+tenant\s+WHERE\s+id\s*=/i;

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text, params);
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

const gemeinsam = await pgliteAlsRolleOhneSuperuser();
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

function postfach() {
  const mails = [];
  return { mails, sendMail: async (mail) => void mails.push(mail), an: (tenant) => mails.filter((m) => m.to === mailAdresse(tenant)) };
}

const konten = {
  accountByTenant: async (tenant) => ({ sub: `sub-${tenant}`, email: mailAdresse(tenant) }),
  setStatus: async () => {},
};

async function meldungAn(speicher, { kunde, type, abo, mailer = null, ereignis = `evt_${kunde}_${type}_${crypto.randomUUID()}` }) {
  const meldung = {
    id: ereignis,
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
  const route = makeStripeWebhookRoute({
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
    mailer,
    numberProvisioner: null,
    nummernFreigabe: null,
    auditStore: { record: async () => {} },
  });
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": signatur } }, res);
  return antwort;
}

const kuendigungZumEnde = (kunde, optionen = {}) =>
  ({ kunde, type: "customer.subscription.updated", abo: stripeAbo({ kunde, kuendigungZumEnde: true }), ...optionen });
const vertragsende = (kunde) =>
  ({ kunde, type: "customer.subscription.deleted", abo: stripeAbo({ kunde, status: "canceled" }) });

function protokoll() {
  const zeilen = [];
  const schreiben = (m) => zeilen.push(String(m));
  return { zeilen, log: schreiben, warn: schreiben, error: schreiben };
}

const mailLauf = (speicher, mailer, logger = protokoll()) =>
  runCancellationMailSweep({ store: speicher, mailer, accounts: konten, config: KONFIG, auditStore: { record: async () => {} }, logger });

function anbieterNummern() {
  const freigegeben = [];
  return { freigegeben, releaseNumber: async (anbieterId) => void freigegeben.push(anbieterId) };
}

const vertragsendeLauf = (speicher, provisioner, logger = protokoll()) =>
  runContractEndCleanupSweep({
    store: speicher,
    numberProvisioner: provisioner,
    nummernFreigabe,
    auditStore: { record: async () => {} },
    logger,
  });

const fehlerausgabeStumm = (t) => {
  for (const art of ["error", "warn", "log"]) t.mock.method(console, art, () => {});
};

test("Kündigung an A ohne Mailer: der Mail-Lauf auf B schickt genau eine Bestätigung und setzt den Vermerk zurück, ein zweiter Lauf auf A schickt keine", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("kuendigung");
  await kundeEintragen(tenant, kunde);
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));

  assert.equal((await meldungAn(a, kuendigungZumEnde(kunde))).status, HTTP_OK);
  assert.equal((await vermerke(tenant)).cancellation_mail_pending, true, "die Meldung vermerkt die offene Bestätigung in der Datenbank");

  const postB = postfach();
  await mailLauf(b, postB);
  assert.equal(postB.an(tenant).length, 1, "B findet den Vermerk, den A nach dem Start von B gesetzt hat, und schickt genau eine Bestätigung");
  assert.equal((await vermerke(tenant)).cancellation_mail_pending, false, "nach dem Versand ist der Vermerk in der Datenbank erledigt");

  const postA = postfach();
  await mailLauf(a, postA);
  assert.equal(postA.an(tenant).length, 0, "A schickt keine zweite Bestätigung, obwohl A den Vermerk selbst gesetzt hatte");
});

test("Kündigung und Freischaltung in derselben Meldung an A mit Mailer: der Kunde bekommt über alle folgenden Läufe auf A und B genau eine Bestätigung", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("kuendigung_aktiv");
  await kundeEintragen(tenant, kunde, { abo_zustand: "zahlung_offen", kyc_level: null });
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));
  const post = postfach();

  assert.equal((await meldungAn(a, kuendigungZumEnde(kunde, { mailer: post }))).status, HTTP_OK);
  await mailLauf(a, post);
  await mailLauf(b, post);
  await mailLauf(a, post);

  assert.equal(post.an(tenant).length, 1, "die Bestätigung geht genau einmal hinaus");
  const danach = await vermerke(tenant);
  assert.equal(danach.cancellation_mail_pending, false, "der Vermerk ist in der Datenbank erledigt");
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

for (const [lauf, art, vorbereiten, starten] of [
  [
    "Mail-Lauf",
    "cancellation_mail_pending",
    (tenant) => gemeinsam.query(OFFENE_KUENDIGUNGSMAIL_SQL, [tenant]),
    (speicher) => mailLauf(speicher, postfach()),
  ],
  [
    "Vertragsende-Lauf",
    "number_release_pending",
    (tenant) => gemeinsam.query("UPDATE tenant SET number_release_pending = true, abo_zustand = 'beendet' WHERE id = $1", [tenant]),
    (speicher) => vertragsendeLauf(speicher, anbieterNummern()),
  ],
]) {
  test(`${lauf}: die offenen Kunden findet genau eine Abfrage je Lauf, ob einer oder drei offen sind`, async (t) => {
    fehlerausgabeStumm(t);
    const abfragen = [];
    const b = await instanz(runnerFuer(gemeinsam, (text) => abfragen.push(text)));
    const zaehlen = async (anzahl) => {
      const namen = [];
      for (let i = 0; i < anzahl; i += 1) {
        const { tenant, kunde } = neuerName(`zaehlen_${art}`);
        await kundeEintragen(tenant, kunde);
        await vorbereiten(tenant);
        namen.push(tenant);
      }
      abfragen.length = 0;
      await starten(b);
      const suchen = abfragen.filter((text) => VERMERK_IN_WHERE.test(text)).length;
      const erledigt = [];
      for (const tenant of namen) if ((await vermerke(tenant))[art] === false) erledigt.push(tenant);
      return { suchen, erledigt, namen };
    };

    const einer = await zaehlen(1);
    const drei = await zaehlen(3);

    assert.equal(einer.suchen, 1, `ein Lauf mit einem offenen Kunden sucht genau einmal in tenant nach ${art}`);
    assert.equal(drei.suchen, 1, `ein Lauf mit drei offenen Kunden sucht ebenfalls genau einmal nach ${art}`);
    assert.deepEqual(drei.erledigt, drei.namen, "alle drei offenen Kunden, die B beim Start nicht kannte, sind danach erledigt");
  });
}

async function webhookMitKaputtemVermerk(muster, kunde, meldung) {
  const zustand = { kaputt: false, getroffen: 0 };
  const a = await instanz(
    runnerFuer(gemeinsam, (text) => {
      if (!zustand.kaputt || !muster.test(text)) return;
      zustand.getroffen += 1;
      throw new Error("Datenbank weg");
    }),
  );
  const ereignis = `evt_${kunde}_wiederholt_${crypto.randomUUID()}`;
  zustand.kaputt = true;
  const erste = await meldungAn(a, { ...meldung(kunde), ereignis });
  await Promise.allSettled([a.schreibvorgaengeAbwarten()]);
  zustand.kaputt = false;
  assert.ok(zustand.getroffen > 0, "Testaufbau: das Schreiben des Vermerks wurde versucht und ist gescheitert");
  return { a, ereignis, erste };
}

test("Scheitert das Schreiben des Kündigungsmail-Vermerks, antwortet der Webhook 503; stellt Stripe dieselbe Meldung erneut zu, bekommt der Kunde genau eine Bestätigung", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("kuendigungsmail_kaputt");
  await kundeEintragen(tenant, kunde);
  const { a, ereignis, erste } = await webhookMitKaputtemVermerk(KUENDIGUNGSMAIL_SCHREIBEN, kunde, kuendigungZumEnde);
  const b = await instanz(runnerFuer(gemeinsam));

  assert.equal(
    erste.status,
    HTTP_SERVICE_UNAVAILABLE,
    `ohne gespeicherten Vermerk darf der Webhook nicht 200 melden, sonst wiederholt Stripe nicht und die Bestätigung geht verloren: ${JSON.stringify(erste.koerper)}`,
  );

  const zweite = await meldungAn(a, { ...kuendigungZumEnde(kunde), ereignis });
  assert.equal(zweite.status, HTTP_OK, JSON.stringify(zweite.koerper));
  assert.equal((await vermerke(tenant)).cancellation_mail_pending, true, "die erneute Zustellung vermerkt die offene Bestätigung in der Datenbank");

  const post = postfach();
  await mailLauf(b, post);
  await mailLauf(a, post);
  assert.equal(post.an(tenant).length, 1, "der Kunde bekommt die Kündigungsbestätigung genau einmal");
  assert.equal((await vermerke(tenant)).cancellation_mail_pending, false, "nach dem Versand ist der Vermerk in der Datenbank erledigt");
});

test("Scheitert beim Vertragsende das Schreiben des Freigabe-Vermerks, antwortet der Webhook 503; stellt Stripe dieselbe Meldung erneut zu, gibt der Lauf auf B die Nummer frei", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("freigabe_vermerk_kaputt");
  await kundeEintragen(tenant, kunde);
  const nummer = await nummerEintragen(tenant);
  const { a, ereignis, erste } = await webhookMitKaputtemVermerk(FREIGABE_VERMERK_SCHREIBEN, kunde, vertragsende);
  const b = await instanz(runnerFuer(gemeinsam));

  assert.equal(
    erste.status,
    HTTP_SERVICE_UNAVAILABLE,
    `ohne gespeicherten Vermerk darf der Webhook nicht 200 melden, sonst bleibt die Nummer ohne Vermerk gebunden: ${JSON.stringify(erste.koerper)}`,
  );

  const zweite = await meldungAn(a, { ...vertragsende(kunde), ereignis });
  assert.equal(zweite.status, HTTP_OK, JSON.stringify(zweite.koerper));
  assert.equal((await vermerke(tenant)).number_release_pending, true, "die erneute Zustellung vermerkt die offene Freigabe in der Datenbank");

  const anbieter = anbieterNummern();
  await vertragsendeLauf(b, anbieter);
  assert.deepEqual(anbieter.freigegeben.filter((id) => id === nummer.anbieterId), [nummer.anbieterId], "die Nummer des Kunden wird beim Anbieter freigegeben");
  assert.equal((await vermerke(tenant)).number_release_pending, false, "nach der Freigabe ist der Vermerk in der Datenbank erledigt");
});

test("Mail-Lauf: scheitert das Zurücksetzen des Vermerks nach dem Versand, steht der Fehler mit dem Kunden im Log und der Vermerk bleibt in der Datenbank stehen", async (t) => {
  fehlerausgabeStumm(t);
  const { tenant, kunde } = neuerName("zuruecksetzen_kaputt");
  await kundeEintragen(tenant, kunde);
  const zustand = { kaputt: false };
  const b = await instanz(
    runnerFuer(gemeinsam, (text) => {
      if (zustand.kaputt && KUENDIGUNGSMAIL_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
    }),
  );
  await gemeinsam.query(OFFENE_KUENDIGUNGSMAIL_SQL, [tenant]);

  const logger = protokoll();
  const post = postfach();
  zustand.kaputt = true;
  await mailLauf(b, post, logger);
  zustand.kaputt = false;

  assert.equal(post.an(tenant).length, 1, "B findet den offenen Vermerk und versendet");
  assert.ok(
    logger.zeilen.some((zeile) => zeile.includes("[cancellation-mail]") && zeile.includes(tenant)),
    `der Fehler steht mit dem Kunden im Log des Laufs: ${JSON.stringify(logger.zeilen)}`,
  );
  assert.equal((await vermerke(tenant)).cancellation_mail_pending, true, "der Vermerk bleibt stehen, der nächste Lauf versucht es erneut");
});

test("Vertragsende-Lauf: ist das Abo eines offenen Kunden nicht lesbar, steht das im Log, und der Lauf gibt die Nummer eines anderen offenen Kunden trotzdem frei", async (t) => {
  fehlerausgabeStumm(t);
  const kaputt = neuerName("abo_unlesbar");
  const heil = neuerName("abo_lesbar");
  await kundeEintragen(kaputt.tenant, kaputt.kunde, { abo_zustand: "beendet", number_release_pending: true });
  await kundeEintragen(heil.tenant, heil.kunde, { abo_zustand: "beendet", number_release_pending: true });
  const nummer = await nummerEintragen(heil.tenant);
  const b = await instanz(
    runnerFuer(gemeinsam, (text, params) => {
      if (ABO_LESEN.test(text) && params?.[0] === kaputt.tenant) throw new Error("Datenbank weg");
    }),
  );
  await gemeinsam.query("UPDATE tenant SET number_release_pending = true WHERE id = ANY($1)", [[kaputt.tenant, heil.tenant]]);

  const logger = protokoll();
  const anbieter = anbieterNummern();
  await vertragsendeLauf(b, anbieter, logger);

  assert.ok(anbieter.freigegeben.includes(nummer.anbieterId), "die Nummer des lesbaren Kunden wird freigegeben");
  assert.equal((await vermerke(heil.tenant)).number_release_pending, false);
  assert.equal((await vermerke(kaputt.tenant)).number_release_pending, true, "beim unlesbaren Kunden bleibt der Vermerk für den nächsten Lauf");
  assert.ok(
    logger.zeilen.some((zeile) => zeile.includes("[contract-end]") && zeile.includes(kaputt.tenant)),
    `der Lesefehler steht mit dem Kunden im Log des Laufs: ${JSON.stringify(logger.zeilen)}`,
  );
});
