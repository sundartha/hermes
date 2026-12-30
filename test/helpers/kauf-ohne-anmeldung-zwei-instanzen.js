import assert from "node:assert/strict";

import { postgresAenderungen } from "../anrufe/hermes-mit-postgres.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import {
  OIDC_KAUF_ECHT_GEHEIMNIS,
  STRIPE_REGISTER_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_KAUF_ECHT_SCHLUESSEL,
  WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_VERWALTUNG_SCHLUESSEL,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { WARTENDE_HINTER_SQL } from "../gemeinsam/sperr-aenderungen.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { prozessAnAdresse, zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { PLAN_PRICE_BOOT_ENV, startTelnyxProvisioningMock } from "../helpers.js";
import { ALARM_PFAD, anbieterMitKaeufen } from "./kauf-ohne-anmeldung-anbieter.js";
import { signiertSenden } from "./stripe-meldung-senden.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { warteBis } from "../pg-helpers.js";

const LAENGER_ALS_AUF_DIE_SPERRE_GEWARTET_WIRD_MS = 11_000;
export const KUNDE = "cus_zwei_instanzen";
export const EMAIL = "zwei.instanzen@kunde.de";
const UMGEBUNG = {
  PAYMENT_ENABLED: "true",
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "US",
  GEO_ENABLED: "false",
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
export const SPERREN_ABLAUFEN_LASSEN = "UPDATE stripe_ereignis_register SET sperre_bis = now() - interval '1 second' WHERE sperre_bis > now()";

export async function aufbau(t, zusatz = {}) {
  if (process.env.CI && !process.env[POSTGRES_VARIABLE]) assert.fail(`${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const anbieter = anbieterMitKaeufen({ workosSchluessel: WORKOS_VERWALTUNG_SCHLUESSEL });
  const [server, telnyx] = [await starteAnbieterServer(anbieter.serverAntwort), await startTelnyxProvisioningMock()];
  t.after(() => Promise.all([server.close(), telnyx.close()]));
  const umgebung = {
    ...UMGEBUNG,
    STRIPE_API_BASE: server.url,
    WORKOS_API_BASE: server.url,
    BETTERSTACK_ALERT_URL: `${server.url}${ALARM_PFAD}`,
    TELNYX_API_BASE: telnyx.url,
    ...zusatz,
  };
  const { a, b } = await zweiProzesseAnAdresse(t, db.adresse, umgebung);
  const verwaltung = adresseFuer(process.env[POSTGRES_VARIABLE], new URL(db.adresse).pathname.slice(1));
  const sql = async (text, werte) => (await mitVerbindung(verwaltung, (verbindung) => verbindung.query(text, werte))).rows;
  const kauf = anbieter.stripe.kaufAnlegen({ kunde: KUNDE, preis: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID, email: EMAIL });
  return { a, b, adresse: db.adresse, weitererServer: (abweichung) => prozessAnAdresse(t, db.adresse, { ...umgebung, ...abweichung }), anbieter, telnyx, sql, kauf, verwaltung, aenderungen: await postgresAenderungen(t, db.adresse) };
}

export const melde = (prozess, ereignis) =>
  signiertSenden({ basis: prozess.localUrl, pfad: "/webhooks/stripe", geheimnis: STRIPE_ROUTEN_GEHEIMNIS }, ereignis);

export const bisVerarbeitet = (t, { a, b, sql, aenderungen }, kunde = KUNDE) =>
  warteBis(t, { quellen: [aenderungen], ausgabe: () => `--- A ---\n${a.stdout}\n--- B ---\n${b.stdout}` }, () => stripeKundeVerarbeitet(sql, kunde));

export async function meldeUndVerarbeite(t, welt, { an, ereignis, kunde }) {
  const antwort = await melde(an, ereignis);
  await bisVerarbeitet(t, welt, kunde);
  return antwort;
}

export async function genauEinKonto({ a, b, sql, anbieter }) {
  const { nutzer } = anbieter.workos;
  assert.equal(nutzer.length, 1, `bei WorkOS gibt es genau einen Nutzer\n--- A ---\n${a.stdout}\n--- B ---\n${b.stdout}`);
  assert.deepEqual(
    await sql(KONTEN_SQL, [KUNDE, EMAIL]),
    [{ sub: nutzer[0].id, email: EMAIL, status: "active", zustand: "aktiv", nummern: 1, bestellungen: 1, begruessungen: 1 }],
    "genau ein Mandant mit einem Konto, einer Nummernbestellung und einer Willkommensmail",
  );
}

const WARTENDE_SQL = `SELECT count(*)::int AS anzahl, pg_sleep(0.02) FROM (${WARTENDE_HINTER_SQL}) AS hinter`;

const BLOCKIERTE_SQL = `SELECT count(*)::int AS anzahl, pg_sleep(0.02) FROM pg_stat_activity
  WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;

function bisGewartetWird({ verwaltung }, { sql, werte = [], anfrage, anzahl = 1 }) {
  let beantwortet = false;
  const merken = () => {
    beantwortet = true;
  };
  anfrage.then(merken, merken);
  return mitVerbindung(verwaltung, async (beobachter) => {
    let wartende = 0;
    while (wartende < anzahl && !beantwortet) {
      const { rows } = await beobachter.query(sql, werte);
      wartende = rows[0].anzahl;
    }
    return wartende >= anzahl;
  });
}

export const bisHinterDerSperreGewartetWird = (welt, { halter, ...weiteres }) =>
  bisGewartetWird(welt, { sql: WARTENDE_SQL, werte: [halter.processID], ...weiteres });

export const bisEineAnfrageBlockiertIst = (welt, anfrage) => bisGewartetWird(welt, { sql: BLOCKIERTE_SQL, anfrage });

export function wartetVergeblichAufDieSperre(welt, anfragen) {
  return mitVerbindung(welt.verwaltung, async (halter) => {
    await halter.query("BEGIN");
    await halter.query("LOCK TABLE stripe_ereignis_register IN EXCLUSIVE MODE");
    const antwort = anfragen();
    await bisHinterDerSperreGewartetWird(welt, { halter, anfrage: antwort });
    await welt.b.uhr.vorstellen(LAENGER_ALS_AUF_DIE_SPERRE_GEWARTET_WIRD_MS);
    await halter.query("COMMIT");
    return antwort;
  });
}

export const berichtige = (instanz, sitzung, email) => request("POST", `${instanz.localUrl}/api/self-service/konto-email`, { cookie: sitzung, body: { email } });

export async function bisAngehalten(halt, berichtigung) {
  const erreicht = await Promise.race([halt.angekommen.then(() => true), berichtigung.then(() => false)]);
  assert.ok(erreicht, `das Berichtigen kommt beim Anbieter an: ${erreicht ? "" : JSON.stringify(await berichtigung)}`);
}
