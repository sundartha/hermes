import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { adminAdresse } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import {
  BREVO_ABO_MESSUNG_SCHLUESSEL,
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { verlangeEingestelltenKunden } from "../gemeinsam/kundenregel.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { GEKUENDIGT, PRO, STARTER, kennungenVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { signiertSenden } from "../helpers/stripe-meldung-senden.js";
import { antworteMit, starteEmpfaenger } from "../last/ersatz-starten.js";
import { meldeBeiHermesAn } from "../last/kundenweg-gegen-ersatz.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { KUENDIGUNG, RUECKNAHME, VERTRAG, starterAbo } from "./kundenmail-ablauf.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const MINUTE_MS = 60_000;
const JETZT = "2027-01-13T10:00:00.000Z";
const WILLKOMMEN = "Welcome to Hermes";
const ALARM_ANFANG = "[Hermes] Kundenmail nicht zugestellt: ";
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });

const adresseVon = (kunde) => `${kunde}@kundenregel.invalid`;
const vorMinuten = (minuten) => new Date(Date.parse(JETZT) - minuten * MINUTE_MS).toISOString();

const umgebung = (nachbau, vorfaelle) => ({
  ...nachbau.umgebungFuerHermes,
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  OIDC_CLIENT_ID: "client_kundenregel",
  OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  STRIPE_WEBHOOK_SECRET: ERSATZ_STRIPE_TESTGEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: STARTER.id,
  STRIPE_BUSINESS_PRICE_ID: PRO.id,
  BREVO_API_KEY: BREVO_ABO_MESSUNG_SCHLUESSEL,
  MAIL_FROM: "absender@kundenregel.invalid",
  BETTERSTACK_ALERT_URL: vorfaelle.url,
});

async function starteDienste(t) {
  const nachbau = await starteNachbau(t);
  const vorfaelle = await starteEmpfaenger(t, (_meldung, antwort) => antworteMit(antwort, HTTP_OK));
  return { nachbau, vorfaelle, env: umgebung(nachbau, vorfaelle) };
}

const KUNDE_SQL = "INSERT INTO tenant (id, status, idp_subject, stripe_customer_id) VALUES ($1, 'active', $1, $2)";
const KONTO_SQL = "INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $1, $2, 'member')";
const MAIL_SQL = `INSERT INTO kundenmail
    (anlass, thema, tenant_id, abo_kennung, sprache, vertragsschluss_at, angelegt_at, freigegeben_at, zustellung_ab, alarmiert_at, entfallen_at)
  VALUES ('willkommen', 'willkommen', $1, $6, 'en', $2, $2, $2, $3, $4, $5) RETURNING id::text`;

function bestandUeber(sql) {
  return {
    async legeKundenAn(name, { mitKonto = true } = {}) {
      await sql(KUNDE_SQL, [name, kennungenVon(name).kunde]);
      if (mitKonto) await sql(KONTO_SQL, [name, adresseVon(name)]);
    },
    async legeMailAn(kunde, { angelegt = JETZT, zustellungAb = angelegt, alarmiert = null, entfallen = null } = {}) {
      const { rows } = await sql(MAIL_SQL, [kunde, angelegt, zustellungAb, alarmiert, entfallen, `${kunde} ${angelegt}`]);
      return rows[0].id;
    },
  };
}

const verschickteMails = async (nachbau) => (await nachbau.anfragen(MAILVERSAND)).map(({ inhalt }) => JSON.parse(inhalt)).map(({ to, subject }) => ({ an: to[0].email, betreff: subject }));
const empfaengerBei = async (nachbau) => (await verschickteMails(nachbau)).map(({ an }) => an);

const KUNDEN_UND_KONTEN_SQL = "SELECT (SELECT count(*)::int FROM tenant) AS kunden, (SELECT count(*)::int FROM account) AS konten";
const MAILS_SQL = "SELECT tenant_id AS kunde, angelegt_at AS angelegt FROM kundenmail WHERE tenant_id = ANY($1) ORDER BY tenant_id, angelegt_at";

async function starteHermes(t) {
  const { nachbau, vorfaelle, env } = await starteDienste(t);
  const srv = await starteHermesAufTestdatenbank({ env });
  t.after(() => srv.stop());
  await verlangeEingestelltenKunden(srv.sql, ["kundenmail"]);
  await srv.hintergrund.anhalten();
  let meldungen = 0;
  return {
    srv,
    sql: srv.sql,
    ...bestandUeber(srv.sql),
    async kundenmailLauf() {
      await srv.hintergrund.starte("kundenmail");
      await srv.hintergrund.abwarten();
    },
    alarmeZu(kunde) {
      const texte = vorfaelle.meldungen().map(({ daten }) => daten.text);
      const zumKunden = texte.filter((text) => text.startsWith(ALARM_ANFANG) && text.includes(` tenant=${kunde} `));
      return zumKunden.map((text) => text.slice(ALARM_ANFANG.length));
    },
    empfaenger: () => empfaengerBei(nachbau),
    betreffeAn: async (kunde) => (await verschickteMails(nachbau)).filter(({ an }) => an === adresseVon(kunde)).map(({ betreff }) => betreff),
    async mailsAusDerDatenbank(kunden) {
      const { rows } = await srv.sql(MAILS_SQL, [kunden]);
      return rows.map(({ kunde, angelegt }) => ({ kunde, angelegt: new Date(angelegt).toISOString() }));
    },
    kundenUndKonten: async () => (await srv.sql(KUNDEN_UND_KONTEN_SQL)).rows[0],
    meldeAn: (name) => meldeBeiHermesAn((pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen }), nachbau, adresseVon(name)),
    async stripeMeldet(t, name, felder) {
      const abo = starterAbo(name, felder);
      await nachbau.legeStripeBestandAn(starterBestand(name, { abos: [abo] }));
      meldungen += 1;
      const ereignis = { id: `evt_kundenregel_${meldungen}`, type: "customer.subscription.updated", created: Date.parse(JETZT) / 1000, data: { object: abo } };
      const { status } = await signiertSenden({ basis: srv.localUrl, pfad: "/webhooks/stripe", geheimnis: ERSATZ_STRIPE_TESTGEHEIMNIS, jetztMs: Date.parse(JETZT) }, ereignis);
      assert.equal(status, HTTP_OK, `Hermes nimmt die Stripe-Meldung zu ${name} an`);
      await srv.warteBis(t, () => stripeKundeVerarbeitet(srv.sql, kennungenVon(name).kunde));
      await srv.hintergrund.abwarten();
    },
  };
}

const hermes = await starteHermes({ after });

beforeEach(() => hermes.srv.uhr.stellen(JETZT));

test("Sind Mails zweier Kunden fällig, bekommt jeder seine an die eigene Adresse, und auch eine Stunde später kommt keine zweite", GRENZE, async () => {
  for (const kunde of ["versand_a", "versand_b"]) {
    await hermes.legeKundenAn(kunde);
    await hermes.legeMailAn(kunde);
  }

  await hermes.kundenmailLauf();
  await hermes.srv.uhr.vorstellen(61 * MINUTE_MS);
  await hermes.kundenmailLauf();

  assert.deepEqual(await hermes.betreffeAn("versand_a"), [WILLKOMMEN]);
  assert.deepEqual(await hermes.betreffeAn("versand_b"), [WILLKOMMEN]);
});

test("Sind zwei Mails gleichzeitig fällig, geht die zuerst angelegte zuerst hinaus, auch wenn ihre Nummern 99 und 100 sind", GRENZE, async () => {
  await hermes.legeKundenAn("nummer_99");
  await hermes.legeKundenAn("nummer_100");
  await hermes.sql("ALTER TABLE kundenmail ALTER COLUMN id RESTART WITH 99");
  assert.equal(await hermes.legeMailAn("nummer_99"), "99");
  assert.equal(await hermes.legeMailAn("nummer_100"), "100");

  await hermes.kundenmailLauf();

  assert.deepEqual((await hermes.empfaenger()).slice(-2), [adresseVon("nummer_99"), adresseVon("nummer_100")]);
});

test("Meldet sich jemand zum ersten Mal an, bekommt er genau eine Willkommensmail", GRENZE, async () => {
  await hermes.meldeAn("neu");

  await hermes.kundenmailLauf();

  assert.deepEqual(await hermes.betreffeAn("neu"), [WILLKOMMEN]);
});

test("Lässt sich die Willkommensmail bei der ersten Anmeldung nicht speichern, bleibt weder Kunde noch Konto zurück, und die nächste Anmeldung bringt genau eine Willkommensmail", GRENZE, async (t) => {
  const vorher = await hermes.kundenUndKonten();
  const stoerung = await stoereDatenbank(t, hermes.sql, { tabelle: "kundenmail", bei: "INSERT" });
  await assert.rejects(hermes.meldeAn("zweiter_versuch"), /Sitzungs-Cookie/, "die Anmeldung scheitert");
  assert.deepEqual(await hermes.kundenUndKonten(), vorher, "Kunden und Konten nach der gescheiterten Anmeldung");
  await stoerung.beheben();

  await hermes.meldeAn("zweiter_versuch");
  await hermes.kundenmailLauf();

  assert.deepEqual(await hermes.betreffeAn("zweiter_versuch"), [WILLKOMMEN]);
});

test("Ist ein neues Abo noch nicht bezahlt, wartet die Bestellbestätigung; sobald Stripe die Zahlung meldet, kommt sie genau einmal", GRENZE, async (t) => {
  await hermes.legeKundenAn("kauf");
  await hermes.stripeMeldet(t, "kauf", { status: "incomplete" });
  await hermes.kundenmailLauf();
  assert.deepEqual(await hermes.betreffeAn("kauf"), [], "vor der Zahlung");

  await hermes.stripeMeldet(t, "kauf", { status: "active" });
  await hermes.kundenmailLauf();

  assert.deepEqual(await hermes.betreffeAn("kauf"), [VERTRAG]);
});

test("Kündigt ein Kunde, bekommt er genau eine Kündigungsbestätigung", GRENZE, async (t) => {
  await hermes.legeKundenAn("kuendigt");
  await hermes.stripeMeldet(t, "kuendigt");
  await hermes.stripeMeldet(t, "kuendigt", GEKUENDIGT);

  await hermes.kundenmailLauf();

  assert.deepEqual(await hermes.betreffeAn("kuendigt"), [VERTRAG, KUENDIGUNG]);
});

test("Nimmt ein Kunde seine Kündigung zurück, bevor ihre Bestätigung hinausging, bekommt er nur die Rücknahme", GRENZE, async (t) => {
  await hermes.legeKundenAn("nimmt_zurueck");
  await hermes.stripeMeldet(t, "nimmt_zurueck");
  await hermes.stripeMeldet(t, "nimmt_zurueck", GEKUENDIGT);
  await hermes.stripeMeldet(t, "nimmt_zurueck");

  await hermes.kundenmailLauf();

  assert.deepEqual(await hermes.betreffeAn("nimmt_zurueck"), [VERTRAG, RUECKNAHME]);
});

const SPAETER = vorMinuten(-120);

for (const { fall, kunde, mitKonto, mail, alarm } of [
  { fall: "seit 60 Minuten freigegeben und nicht versendet ist,", kunde: "seit_60", mitKonto: true, mail: { angelegt: vorMinuten(60), zustellungAb: SPAETER }, alarm: ["anlass=willkommen"] },
  { fall: "erst seit 59 Minuten freigegeben ist,", kunde: "seit_59", mitKonto: true, mail: { angelegt: vorMinuten(59), zustellungAb: SPAETER }, alarm: [] },
  { fall: "Hermes ablegt, weil der Kunde kein Konto hat,", kunde: "ohne_konto", mitKonto: false, mail: { angelegt: JETZT }, alarm: ["anlass=willkommen grund=KEIN_EMPFAENGER"] },
  { fall: "Hermes ablegt, nachdem sie schon als überfällig gemeldet war,", kunde: "schon_gemeldet", mitKonto: false, mail: { angelegt: vorMinuten(90), alarmiert: vorMinuten(30) }, alarm: [] },
  { fall: "verworfen ist, weil der Kunde seine Kündigung zurücknahm,", kunde: "verworfen", mitKonto: true, mail: { angelegt: vorMinuten(90), entfallen: vorMinuten(80) }, alarm: [] },
])
  test(`Eine Kundenmail, die ${fall} löst ${alarm.length === 0 ? "keinen Alarm" : "im selben Lauf genau einen Alarm"} aus`, GRENZE, async () => {
    await hermes.legeKundenAn(kunde, { mitKonto });
    const id = await hermes.legeMailAn(kunde, mail);
    const erwartet = alarm.map((angaben) => `id=${id} tenant=${kunde} ${angaben}`);

    await hermes.kundenmailLauf();
    assert.deepEqual(hermes.alarmeZu(kunde), erwartet, "nach dem ersten Lauf");

    await hermes.kundenmailLauf();
    assert.deepEqual(hermes.alarmeZu(kunde), erwartet, "nach dem zweiten Lauf");
  });

test("Scheitert die Datenbank beim Melden einer überfälligen Mail, kommt der Alarm eines anderen Kunden trotzdem, und beide kommen insgesamt genau einmal", GRENZE, async (t) => {
  const ueberfaellig = { angelegt: vorMinuten(90), zustellungAb: SPAETER };
  for (const kunde of ["alarm_gestoert", "alarm_daneben"]) {
    await hermes.legeKundenAn(kunde);
    await hermes.legeMailAn(kunde, ueberfaellig);
  }
  const stoerung = await stoereDatenbank(t, hermes.sql, { tabelle: "kundenmail", bei: "UPDATE", wenn: "NEW.tenant_id = 'alarm_gestoert'" });
  await assert.rejects(hermes.kundenmailLauf(), /gestört/, "der Lauf meldet den Ausfall");
  await stoerung.beheben();

  await hermes.kundenmailLauf();

  assert.equal(hermes.alarmeZu("alarm_gestoert").length, 1, "Alarme zum gestörten Kunden");
  assert.equal(hermes.alarmeZu("alarm_daneben").length, 1, "Alarme zum anderen Kunden");
});

test("Bricht der Lauf ab, nachdem er eine Mail abgelegt hat, erfährt der Betrieb trotzdem genau einmal davon", GRENZE, async (t) => {
  await hermes.legeKundenAn("abgelegt", { mitKonto: false });
  await hermes.legeMailAn("abgelegt", { angelegt: vorMinuten(2) });
  await hermes.legeKundenAn("bricht_ab", { mitKonto: false });
  await hermes.legeMailAn("bricht_ab", { angelegt: vorMinuten(1) });
  const stoerung = await stoereDatenbank(t, hermes.sql, { tabelle: "kundenmail", bei: "UPDATE", wenn: "NEW.tenant_id = 'bricht_ab' AND NEW.entfallen_at IS NOT NULL" });
  await assert.rejects(hermes.kundenmailLauf(), /gestört/, "der Lauf meldet den Ausfall");
  await stoerung.beheben();

  await hermes.srv.uhr.vorstellen(6 * MINUTE_MS);
  await hermes.kundenmailLauf();

  assert.equal(hermes.alarmeZu("abgelegt").length, 1, "Alarme zur Mail, die vor dem Abbruch abgelegt war");
  assert.equal(hermes.alarmeZu("bricht_ab").length, 1, "Alarme zur Mail, bei der der Lauf abbrach");
});

const VOR_2021 = "2020-12-31T22:59:59.000Z";
const AB_2021 = "2020-12-31T23:00:00.000Z";

test("Im Januar 2027 löscht Hermes Mails von vor 2021 (Berliner Zeit), auch die eines gelöschten Kunden, und behält die von 2021", GRENZE, async () => {
  await hermes.legeKundenAn("aufbewahrung");
  for (const kunde of ["aufbewahrung", "geloeschter_kunde"])
    for (const angelegt of [VOR_2021, AB_2021]) await hermes.legeMailAn(kunde, { angelegt, entfallen: angelegt });

  await hermes.kundenmailLauf();

  assert.deepEqual(await hermes.mailsAusDerDatenbank(["aufbewahrung", "geloeschter_kunde"]), [
    { kunde: "aufbewahrung", angelegt: AB_2021 },
    { kunde: "geloeschter_kunde", angelegt: AB_2021 },
  ]);
});

const ZWANZIG_KUNDEN = Array.from({ length: 20 }, (_, nr) => `kunde_${String(nr).padStart(2, "0")}`);

test("Verschicken zwei Instanzen gleichzeitig die fälligen Mails von 20 Kunden, bekommt jeder Kunde genau eine", GRENZE, async (t) => {
  const { nachbau, env } = await starteDienste(t);
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const { a, b } = await zweiProzesseAnAdresse(t, db.adresse, env);
  await Promise.all([a.hintergrund.anhalten(), b.hintergrund.anhalten()]);
  await Promise.all([a.uhr.stellen(JETZT), b.uhr.stellen(JETZT)]);
  await mitVerbindung(adminAdresse(db.adresse), async (verwaltung) => {
    const sql = (text, werte) => verwaltung.query(text, werte);
    await verlangeEingestelltenKunden(sql, ["kundenmail"]);
    const { legeKundenAn, legeMailAn } = bestandUeber(sql);
    for (const kunde of ZWANZIG_KUNDEN) {
      await legeKundenAn(kunde);
      await legeMailAn(kunde);
    }
  });

  await Promise.all([a.hintergrund.starte("kundenmail"), b.hintergrund.starte("kundenmail")]);

  assert.deepEqual((await empfaengerBei(nachbau)).toSorted(), ZWANZIG_KUNDEN.map(adresseVon));
});
