import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pg from "pg";

import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufOhnePool } from "../gemeinsam/abruf-ohne-pool.mjs";
import { adresseFuer, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { aboMitFreienMinuten, KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { startRouterApp } from "../operator-route-app.js";
import { legeAnrufeAn } from "../pg-helpers.js";
import { DEUTSCH, starteUebersetzer } from "./uebersetzer-attrappe.js";

const HTTP_OK = 200;
const STOERUNG = "Datenbank gestört";
export const ZEIT = "2026-01-02T00:00:00.000Z";
export const ZUSAMMENFASSUNG_DEUTSCH = "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.";

const NUMMER_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ('num_' || $1, $1, $2, 'telnyx', 'active', 'DE')";
const KONTO_SQL = "INSERT INTO account (sub, email, tenant_id) VALUES ('sub_' || $1, $1 || '@kunde.invalid', $1)";
const UEBERSETZUNG_SQL = `INSERT INTO zusammenfassung_uebersetzt (call_id, sprache, tenant_id, texte) VALUES ($1, 'de', $2, $3)`;
const FRISTEN_SQL = "SELECT current_setting('statement_timeout') AS anweisung, current_setting('lock_timeout') AS sperre";
const OFFENE_TRANSAKTIONEN_SQL = `SELECT query FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`;

function beobachteDatenbank(t) {
  const lage = Object.assign(new EventEmitter(), { anweisungen: [], verbindungen: 0, stoerung: null, fristenBei: null, fristen: [] });
  let halt = null;
  lage.halteNaechsteVerbindungAn = () => {
    halt = { angekommen: Promise.withResolvers(), weiter: Promise.withResolvers() };
    return { angekommen: halt.angekommen.promise, weiter: halt.weiter.resolve };
  };
  const { query } = pg.Client.prototype;
  const { connect } = pg.Pool.prototype;
  t.mock.method(pg.Client.prototype, "query", function beobachtet(...angaben) {
    const [sql] = angaben;
    lage.anweisungen.push(sql);
    lage.emit("aenderung");
    if (lage.stoerung?.test(sql)) return Promise.reject(new Error(STOERUNG));
    if (lage.fristenBei?.test(sql)) lage.fristen.push(query.call(this, FRISTEN_SQL).then(({ rows }) => rows[0]));
    return query.apply(this, angaben);
  });
  t.mock.method(pg.Pool.prototype, "connect", function gezaehlt(...angaben) {
    lage.verbindungen += 1;
    if (!halt) return connect.apply(this, angaben);
    const { angekommen, weiter } = halt;
    halt = null;
    angekommen.resolve();
    return weiter.promise.then(() => connect.apply(this, angaben));
  });
  return lage;
}

export async function starteAnrufansicht(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const modell = await starteUebersetzer();
  t.after(() => modell.close());
  const [modul, { makeReadRoutes }, { erzeugeTexte }] = await importNachKonfiguration(
    { ANTHROPIC_BASE_URL: modell.url },
    { store: pgSpeicherKonfiguration(db.adresse), llm: { anthropicApiKey: "test-anrufansicht" } },
    () => import("../../src/store/eingang.ts"),
    () => import("../../src/anrufe/routen/api-read.ts"),
    () => import("../../src/anrufe/eingang.ts"),
  );
  const speicher = await oeffneSpeicherAn(modul);
  const verwaltung = new pg.Client({ connectionString: adresseFuer(process.env[POSTGRES_VARIABLE], new URL(db.adresse).pathname.slice(1)) });
  verwaltung.on("error", () => {});
  await verwaltung.connect();
  t.after(() => verwaltung.end());
  const anfragen = Object.assign(new EventEmitter(), { anzahl: 0 });
  const app = await startRouterApp(
    makeReadRoutes({
      store: speicher,
      config: withConfigNamespaces({ minutenJeTarif: KONTINGENT_JE_TARIF, llmModel: "claude-haiku-4-5", voiceEngine: "budget" }),
      audit: () => {},
      tenant: {
        requestTenant: (req) => {
          anfragen.anzahl += 1;
          anfragen.emit("aenderung");
          return req.headers["x-kunde"];
        },
        requireTenant: (req) => req.headers["x-kunde"],
        tenantOwnsCall: (anruf, tenantId) => anruf.tenantId === tenantId,
      },
      ergebnisseIn: erzeugeTexte(speicher.texteErzeugt).ergebnisseIn,
    }),
  );
  t.after(app.close);
  return { anfragen, app, modell, speicher, verwaltung, datenbank: beobachteDatenbank(t) };
}

export const laufend = (felder) => ({ direction: "outbound", status: "active", startedAt: ZEIT, ...felder });

export async function kundeMit({ app, speicher, verwaltung }, { kunde, nummer, anrufe }) {
  await verwaltung.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [kunde]);
  await legeAnrufeAn(verwaltung, anrufe.map((anruf) => ({ ...anruf, tenantId: kunde })));
  await verwaltung.query(NUMMER_SQL, [kunde, nummer]);
  await verwaltung.query(KONTO_SQL, [kunde]);
  await speicher.setTenantSubscription(kunde, { ...aboMitFreienMinuten(), subscriptionId: `sub_${kunde}` });
  return async (pfad) => {
    const antwort = await abrufOhnePool(`${app.base}${pfad}`, { headers: { "x-kunde": kunde } });
    const text = await antwort.text();
    return { status: antwort.status, text, body: antwort.status === HTTP_OK ? JSON.parse(text) : null };
  };
}

export const uebersetzungLiegtVor = ({ verwaltung }, { kunde, callId }) =>
  verwaltung.query(UEBERSETZUNG_SQL, [callId, kunde, JSON.stringify(DEUTSCH)]);

export async function gemessen(datenbank, abruf) {
  Object.assign(datenbank, { anweisungen: [], verbindungen: 0 });
  const antwort = await abruf();
  return { antwort, anweisungen: datenbank.anweisungen, verbindungen: datenbank.verbindungen };
}

const aufEinerZeile = (sql) => sql.replace(/\s+/g, " ").slice(0, 80);

export function pruefeAufwand({ anweisungen, verbindungen }, hoechstens) {
  assert.ok(anweisungen.length > 0, "Ausgangslage: der Abruf hat die Datenbank gefragt");
  assert.ok(anweisungen.length <= hoechstens, `${String(anweisungen.length)} Anweisungen, erlaubt sind ${String(hoechstens)}:\n${anweisungen.map(aufEinerZeile).join("\n")}`);
  assert.equal(verbindungen, 1, "Datenbankverbindungen, die der Abruf belegt hat");
}

export const offeneTransaktionen = async ({ verwaltung }) => (await verwaltung.query(OFFENE_TRANSAKTIONEN_SQL)).rows;
