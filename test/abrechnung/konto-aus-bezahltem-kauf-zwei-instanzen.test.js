import assert from "node:assert/strict";
import { test } from "node:test";

import { postgresAenderungen } from "../anrufe/hermes-mit-postgres.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import {
  OIDC_KAUF_ECHT_GEHEIMNIS,
  STRIPE_REGISTER_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_KAUF_ECHT_SCHLUESSEL,
  WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_VERWALTUNG_SCHLUESSEL,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { PLAN_PRICE_BOOT_ENV, startTelnyxProvisioningMock } from "../helpers.js";
import { aboGemeldet, ALARM_PFAD, anbieterMitKaeufen, ANLEGEN, HTTP_STOERUNG, kaufGemeldet, SUCHE_NACH_EMAIL } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { signiertSenden } from "../helpers/stripe-meldung-senden.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 240_000 };
const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const LAENGER_ALS_AUF_DIE_SPERRE_GEWARTET_WIRD_MS = 11_000;
const KUNDE = "cus_zwei_instanzen";
const EMAIL = "zwei.instanzen@kunde.de";
const BESTELL_PFAD = "/v2/number_orders";
const UMGEBUNG = {
  PAYMENT_ENABLED: "true",
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "US",
  GEO_ENABLED: "false",
  MAX_NUMBERS: "10",
  MAX_NUMBERS_PER_TENANT: "1",
  STRIPE_SECRET_KEY: STRIPE_REGISTER_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_API_KEY: TELNYX_KAUF_ECHT_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "conn_zwei_instanzen",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  OIDC_CLIENT_ID: "zwei-instanzen-client",
  OIDC_CLIENT_SECRET: OIDC_KAUF_ECHT_GEHEIMNIS,
  WORKOS_MANAGEMENT_API_KEY: WORKOS_VERWALTUNG_SCHLUESSEL,
  ...PLAN_PRICE_BOOT_ENV,
};
const KONTEN_SQL = `SELECT a.sub, a.email, t.status, t.abo_zustand AS zustand,
    (SELECT count(*)::int FROM number n WHERE n.tenant_id = t.id) AS nummern,
    (SELECT count(*)::int FROM provisioning_job j WHERE j.tenant_id = t.id) AS bestellungen,
    (SELECT count(*)::int FROM kundenmail m WHERE m.tenant_id = t.id AND m.anlass = 'willkommen') AS begruessungen
  FROM tenant t LEFT JOIN account a ON a.tenant_id = t.id
  WHERE t.stripe_customer_id = $1 OR a.email = $2`;
const SPERREN_ABLAUFEN_LASSEN = "UPDATE stripe_ereignis_register SET sperre_bis = now() - interval '1 second' WHERE sperre_bis > now()";

async function aufbau(t) {
  if (process.env.CI && !process.env[POSTGRES_VARIABLE]) assert.fail(`${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const anbieter = anbieterMitKaeufen({ workosSchluessel: WORKOS_VERWALTUNG_SCHLUESSEL });
  const [server, telnyx] = [await starteAnbieterServer(anbieter.serverAntwort), await startTelnyxProvisioningMock()];
  t.after(() => Promise.all([server.close(), telnyx.close()]));
  const { a, b } = await zweiProzesseAnAdresse(t, db.adresse, {
    ...UMGEBUNG,
    STRIPE_API_BASE: server.url,
    WORKOS_API_BASE: server.url,
    BETTERSTACK_ALERT_URL: `${server.url}${ALARM_PFAD}`,
    TELNYX_API_BASE: telnyx.url,
  });
  const verwaltung = adresseFuer(process.env[POSTGRES_VARIABLE], new URL(db.adresse).pathname.slice(1));
  const sql = async (text, werte) => (await mitVerbindung(verwaltung, (verbindung) => verbindung.query(text, werte))).rows;
  const kauf = anbieter.stripe.kaufAnlegen({ kunde: KUNDE, preis: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID, email: EMAIL });
  return { a, b, anbieter, telnyx, sql, kauf, verwaltung, aenderungen: await postgresAenderungen(t, db.adresse) };
}

const melde = (prozess, ereignis) =>
  signiertSenden({ basis: prozess.localUrl, pfad: "/webhooks/stripe", geheimnis: STRIPE_ROUTEN_GEHEIMNIS }, ereignis);

const alarmeZu = ({ anbieter }, { kunde }) => anbieter.alarme.filter(({ status, text }) => status === "alert" && text.includes(kunde));

function kaufMitVergebenerEmail({ anbieter }) {
  const email = "vergeben@kunde.de";
  anbieter.workos.anlegen({ email });
  return anbieter.stripe.kaufAnlegen({ kunde: "cus_email_vergeben", preis: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID, email });
}

async function andererKaufAlarmiert(welt) {
  const kauf = kaufMitVergebenerEmail(welt);
  assert.equal((await melde(welt.b, kaufGemeldet(kauf))).status, HTTP_OK);
  assert.equal(alarmeZu(welt, kauf).length, 1, "Gegenprobe: ein bezahlter Kauf ohne Konto löst im selben Aufbau einen Alarm aus");
}

async function genauEinKonto({ a, b, sql, anbieter }) {
  const { nutzer } = anbieter.workos;
  assert.equal(nutzer.length, 1, `bei WorkOS gibt es genau einen Nutzer\n--- A ---\n${a.stdout}\n--- B ---\n${b.stdout}`);
  assert.deepEqual(
    await sql(KONTEN_SQL, [KUNDE, EMAIL]),
    [{ sub: nutzer[0].id, email: EMAIL, status: "active", zustand: "aktiv", nummern: 1, bestellungen: 1, begruessungen: 1 }],
    "genau ein Mandant mit einem Konto, einer Nummernbestellung und einer Willkommensmail",
  );
}

test("Meldet Stripe denselben Kauf gleichzeitig und mehrfach an zwei Instanzen, entstehen ein WorkOS-Nutzer, ein Mandant und eine Nummernbestellung", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;
  const { a, b, kauf, telnyx, aenderungen } = welt;

  const gleichzeitig = [a, b].flatMap((prozess) => [kaufGemeldet(kauf), aboGemeldet(kauf), kaufGemeldet(kauf)].map((ereignis) => melde(prozess, ereignis)));
  const antworten = await Promise.all(gleichzeitig);
  antworten.push(await melde(b, kaufGemeldet(kauf)), await melde(a, aboGemeldet(kauf)));

  assert.deepEqual([...new Set(antworten.map(({ status }) => status))], [HTTP_OK]);
  await genauEinKonto(welt);
  const beiTelnyx = () => telnyx.requests.filter(({ method, path }) => method === "POST" && path === BESTELL_PFAD).length;
  await warteBis(t, { quellen: [aenderungen] }, () => beiTelnyx() > 0);
  assert.equal(beiTelnyx(), 1, "bei Telnyx wird eine Nummer bestellt");
});

const zweiterLaufWirdZuerstFertig = async ({ a, b, kauf }, { langsam, ablaufen }) => {
  const ersteMeldung = melde(a, kaufGemeldet(kauf));
  await Promise.race([langsam.angekommen, ersteMeldung]);
  await ablaufen();
  const zweite = await melde(b, kaufGemeldet(kauf));
  langsam.weiter();
  return [await ersteMeldung, zweite];
};

const zweiterLaufSuchtWaehrendDerErsteAnlegt = async ({ a, b, kauf, anbieter }, { langsam, ablaufen }) => {
  const ersteMeldung = melde(a, kaufGemeldet(kauf));
  await Promise.race([langsam.angekommen, ersteMeldung]);
  await ablaufen();
  const suche = anbieter.anhalten(SUCHE_NACH_EMAIL);
  const zweiteMeldung = melde(b, kaufGemeldet(kauf));
  await Promise.race([suche.angekommen, zweiteMeldung]);
  langsam.weiter();
  const erste = await ersteMeldung;
  suche.weiter();
  return [erste, await zweiteMeldung];
};

const UEBERLAPPUNGEN = [
  ["der zweite Lauf legt den Nutzer an, bevor WorkOS den Auftrag des ersten bearbeitet", {}, zweiterLaufWirdZuerstFertig],
  ["der erste Lauf hat den Nutzer schon angelegt und wartet nur noch auf die Antwort", { nachAusfuehrung: true }, zweiterLaufWirdZuerstFertig],
  ["der erste Lauf legt den Nutzer an, während der zweite noch nach ihm sucht", {}, zweiterLaufSuchtWaehrendDerErsteAnlegt],
];

for (const [fall, halt, ablauf] of UEBERLAPPUNGEN) {
  test(`WorkOS ist langsamer als die Sperre des Kaufs, und ${fall}: beide Meldungen gelingen, es gibt genau ein Konto`, ZEITGRENZE, async (t) => {
    const welt = await aufbau(t);
    if (!welt) return;
    const { a, b, sql, anbieter } = welt;
    await Promise.all([a.uhr.anhalten(), b.uhr.anhalten()]);
    const langsam = anbieter.anhalten(ANLEGEN, halt);

    const antworten = await ablauf(welt, { langsam, ablaufen: () => sql(SPERREN_ABLAUFEN_LASSEN) });

    assert.deepEqual(antworten.map(({ status }) => status), [HTTP_OK, HTTP_OK], `--- A ---\n${a.stdout}\n--- B ---\n${b.stdout}`);
    await genauEinKonto(welt);
    assert.deepEqual(alarmeZu(welt, welt.kauf), [], "ein gelungener Kauf löst keinen Alarm aus");
  });
}

test("Meldet Stripe einen Kauf mit vergebener E-Mail gleichzeitig und mehrfach an zwei Instanzen, kommt genau ein Alarm", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;
  const { a, b } = welt;
  const kauf = kaufMitVergebenerEmail(welt);

  const antworten = await Promise.all([a, b].flatMap((prozess) => [kaufGemeldet(kauf), aboGemeldet(kauf)].map((ereignis) => melde(prozess, ereignis))));
  antworten.push(await melde(b, kaufGemeldet(kauf)), await melde(a, kaufGemeldet(kauf)));

  assert.deepEqual([...new Set(antworten.map(({ status }) => status))], [HTTP_OK]);
  assert.equal(alarmeZu(welt, kauf).length, 1, `zwei Instanzen melden denselben Kauf nur einmal: ${JSON.stringify(welt.anbieter.alarme)}`);
});

test("Scheitert ein langsamer Lauf, während ein zweiter das Konto schon angelegt hat, kommt kein Alarm", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;
  const { a, b, sql, anbieter, kauf } = welt;
  await Promise.all([a.uhr.anhalten(), b.uhr.anhalten()]);
  const langsam = anbieter.anhalten(ANLEGEN);

  const ersteMeldung = melde(a, kaufGemeldet(kauf));
  await Promise.race([langsam.angekommen, ersteMeldung]);
  await sql(SPERREN_ABLAUFEN_LASSEN);
  assert.equal((await melde(b, kaufGemeldet(kauf))).status, HTTP_OK);
  langsam.weiter({ status: HTTP_STOERUNG, koerper: { message: "Internal Server Error" } });
  await ersteMeldung;

  await genauEinKonto(welt);
  assert.deepEqual(alarmeZu(welt, kauf), [], "das Konto ist da, es gibt nichts zu alarmieren");
  await andererKaufAlarmiert(welt);
});

const WARTENDE_SQL = `SELECT count(*)::int AS anzahl, pg_sleep(0.02) FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock'`;

async function wartetVergeblichAufDieSperre({ b, kauf, verwaltung }) {
  return mitVerbindung(verwaltung, async (halter) => {
    await halter.query("BEGIN");
    await halter.query("LOCK TABLE stripe_ereignis_register IN EXCLUSIVE MODE");
    const antwort = melde(b, kaufGemeldet(kauf));
    await mitVerbindung(verwaltung, async (beobachter) => {
      let wartende = 0;
      while (wartende === 0) {
        const { rows } = await beobachter.query(WARTENDE_SQL);
        wartende = rows[0].anzahl;
      }
    });
    await b.uhr.vorstellen(LAENGER_ALS_AUF_DIE_SPERRE_GEWARTET_WIRD_MS);
    await halter.query("COMMIT");
    return antwort;
  });
}

test("Wartet eine Instanz vergeblich, weil die andere den Kauf noch bearbeitet, soll Stripe wiederholen, aber es kommt kein Alarm", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;
  const { a, b, anbieter, kauf } = welt;
  await Promise.all([a.uhr.anhalten(), b.uhr.anhalten()]);
  const langsam = anbieter.anhalten(ANLEGEN);
  const ersteMeldung = melde(a, kaufGemeldet(kauf));
  await Promise.race([langsam.angekommen, ersteMeldung]);

  assert.equal((await wartetVergeblichAufDieSperre(welt)).status, HTTP_NICHT_VERFUEGBAR, "wer nicht an die Reihe kommt, lässt Stripe wiederholen");
  langsam.weiter();
  assert.equal((await ersteMeldung).status, HTTP_OK);

  await genauEinKonto(welt);
  assert.deepEqual(alarmeZu(welt, kauf), [], "Warten allein ist kein verlorener Kauf");
  await andererKaufAlarmiert(welt);
});
