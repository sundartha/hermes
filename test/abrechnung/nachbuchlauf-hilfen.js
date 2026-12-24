import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, on, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STDIN_FUER_ELTERNWAECHTER } from "../gemeinsam/elternwaechter.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BASE_ENV, OWNER_TEST_NUMBER, ROOT, elFakeFuerStart } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, legeNummernAn, makePgStoreMitSperre, warteBis } from "../pg-helpers.js";
import { neuePglite } from "../pglite-helfer.js";

export const MANDANT_A = "tenant_nachbuch_a";
export const MANDANT_B = "tenant_nachbuch_b";
export const MINUTEN = 5;
export const KEINE_CENT = 0;
export const MS_JE_MINUTE = 60_000;
const MS_JE_STUNDE = 60 * MS_JE_MINUTE;
export const JETZT = "2027-03-15T12:00:00.000Z";
const TAKT_MS = String(MS_JE_MINUTE);
const FRIST_MS = 30_000;
const BEREIT = /laeuft auf http:\/\/localhost:(\d+)/;
const KIND_SKRIPT = "test/abrechnung/nachbuchlauf-kind.js";
const DATENBANK_ADRESSE = "postgres://nachbuchlauf.invalid/hermes";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const MANDANT_ANLEGEN_SQL = `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level)
  VALUES ($1, 'active', 'Mandant Test', 'Mandant', 'card')`;
const FEHLER_FUNKTION_SQL = `CREATE FUNCTION schreiben_weg() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Datenbank weg'; END $$`;
const EREIGNISSE_SQL = `SELECT id, kind, call_id, quantity::int AS quantity, cost_cents::int AS cost_cents, occurred_at
  FROM usage_event WHERE tenant_id = $1 AND call_id = $2 ORDER BY id`;
const ANRUF_SQL = `SELECT ended_at, billed_at IS NOT NULL AS abgerechnet, estimated_cost_cents::int AS kosten
  FROM call WHERE tenant_id = $1 AND id = $2`;
const NUTZUNG_SQL = "SELECT spend_month_cost_cents::int AS cent FROM usage WHERE tenant_id = $1";

export const ereignisStoerung = (mandant) => `CREATE TRIGGER ereignis_weg BEFORE INSERT ON usage_event
  FOR EACH ROW WHEN (NEW.tenant_id = '${mandant}') EXECUTE FUNCTION schreiben_weg()`;
export const EREIGNIS_HEILUNG = "DROP TRIGGER ereignis_weg ON usage_event";

const ALTBESTAND_ENDE_SQL = "UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1";
const datenbankJeSpeicher = new WeakMap();

const vorStunden = (stunden) => new Date(Date.parse(JETZT) - stunden * MS_JE_STUNDE).toISOString();

export async function offenerAnruf(speicher, { mandant = MANDANT_A, endeVorStunden = 1, beendet = true, dauerMinuten = MINUTEN } = {}) {
  const call = speicher.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Test", tenantId: mandant, provider: "telnyx" });
  const ende = vorStunden(endeVorStunden);
  const angenommen = new Date(Date.parse(ende) - dauerMinuten * MS_JE_MINUTE).toISOString();
  call.answeredAt = angenommen;
  await speicher.persistCall(call.id);
  await speicher.drainFlushes();
  if (beendet) {
    const db = datenbankJeSpeicher.get(speicher);
    await db.query(MANDANT_SETZEN_SQL, [mandant]);
    await db.query(ALTBESTAND_ENDE_SQL, [call.id, ende]);
  }
  return { callId: call.id, mandant, ende, angenommen };
}

async function speicherMitMandanten(db) {
  await db.exec(`CREATE ROLE migrations_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE ON SCHEMA public TO migrations_rolle;
    SET ROLE migrations_rolle;`);
  const runner = { withClient: (arbeit) => arbeit({ query: (sql, werte) => db.query(sql, werte), exec: (sql) => db.exec(sql) }) };
  await makePgStoreMitSperre(runner).init();
  for (const mandant of [MANDANT_A, MANDANT_B]) {
    await db.query(MANDANT_SETZEN_SQL, [mandant]);
    await db.query(MANDANT_ANLEGEN_SQL, [mandant]);
  }
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  datenbankJeSpeicher.set(speicher, db);
  const nummer = { id: "num_nachbuchlauf", ...OWNER_TEST_NUMBER, tenantId: BOOTSTRAP_TENANT_ID, status: "active", providerNumberId: null };
  await db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));
  return speicher;
}

export async function abzugMit(einrichten, { stoerung } = {}) {
  const db = await neuePglite();
  const speicher = await speicherMitMandanten(db);
  const anrufe = await einrichten({ speicher, db });
  await speicher.drainFlushes();
  await db.exec(FEHLER_FUNKTION_SQL);
  if (stoerung) await db.exec(stoerung);
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-nachbuchlauf-"));
  const abzug = path.join(ordner, "datenbank.tar");
  const inhalt = await db.dumpDataDir("none");
  fs.writeFileSync(abzug, Buffer.from(await inhalt.arrayBuffer()));
  return { ordner, abzug, anrufe };
}

export const zahlungsUmgebung = (zusatz) => ({
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_API_BASE: "http://127.0.0.1:9",
  NUMBER_SETUP_FEE_CENTS: "100",
  STRIPE_STARTER_PRICE_ID: "price_starter_nachbuchlauf",
  STRIPE_BUSINESS_PRICE_ID: "price_business_nachbuchlauf",
  VOICE_TARIFF_DOMESTIC_CENTS: "20",
  VOICE_TARIFF_DEFAULT_CENTS: "20",
  ...zusatz,
});

async function beende(kind, signal) {
  if (kind.exitCode !== null || kind.signalCode !== null) return;
  const beendet = once(kind, "exit");
  kind.kill(signal);
  await beendet;
}

const istAntwort = (nachricht) => Object.hasOwn(nachricht ?? {}, "ergebnis") || Object.hasOwn(nachricht ?? {}, "fehler");

async function auftragAn(kind, auftrag, fristMs) {
  const nachrichten = on(kind, "message", { signal: AbortSignal.timeout(fristMs) });
  kind.send(auftrag);
  for await (const [nachricht] of nachrichten) {
    if (!istAntwort(nachricht)) continue;
    assert.equal(nachricht.fehler, undefined);
    return nachricht.ergebnis;
  }
}

export function liesAlsMandant(db, { mandant, text, werte }) {
  return db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [mandant]);
    return (await transaktion.query(text, werte)).rows;
  });
}

export function kindAnbinden(kind, { auftragFristMs = FRIST_MS } = {}) {
  const aenderungen = new EventEmitter();
  let text = "";
  const sammeln = (teil) => {
    text += teil;
    aenderungen.emit("aenderung", "log");
  };
  kind.stdout.on("data", sammeln);
  kind.stderr.on("data", sammeln);
  kind.on("message", (nachricht) => {
    if (nachricht?.art === "aenderung") aenderungen.emit("aenderung", nachricht.quelle);
  });
  const ausgabe = () => text;
  const warteBisKind = (t, bedingung) => warteBis(t, { quellen: [aenderungen], kind, ausgabe }, bedingung);
  return {
    ausgabe,
    aenderungen,
    warteBis: warteBisKind,
    auftrag: (auftrag) => auftragAn(kind, auftrag, auftragFristMs),
    port: async (t) => (await warteBisKind(t, () => BEREIT.exec(text)))[1],
  };
}

export async function instanz(t, { ordner, abzug }) {
  const zusatz = { DATA_DIR: ordner, COST_TRUING_SWEEP_INTERVAL_MS: TAKT_MS, NACHBUCHLAUF_JETZT: JETZT };
  const umgebung = pgStartUmgebung(DATENBANK_ADRESSE, zahlungsUmgebung(zusatz));
  const kind = spawn(process.execPath, [KIND_SKRIPT, abzug], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...elFakeFuerStart(umgebung) }),
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
  });
  t.after(() => beende(kind, "SIGTERM"));
  const anbindung = kindAnbinden(kind);
  const lies = (mandant, sql, werte) => anbindung.auftrag({ art: "lies", mandant, text: sql, werte });
  const basis = `http://127.0.0.1:${await anbindung.port(t)}`;
  const anrufZeile = async ({ mandant, callId }) => (await lies(mandant, ANRUF_SQL, [mandant, callId]))[0];
  return {
    ausgabe: anbindung.ausgabe,
    aenderungen: anbindung.aenderungen,
    warteBis: anbindung.warteBis,
    anrufZeile,
    ereignisse: ({ mandant, callId }) => lies(mandant, EREIGNISSE_SQL, [mandant, callId]),
    nutzung: async (mandant) => (await lies(mandant, NUTZUNG_SQL, [mandant]))[0].cent,
    abgerechnet: (kontext, anruf) => anbindung.warteBis(kontext, async () => (await anrufZeile(anruf)).abgerechnet),
    fuehreAus: (sql) => anbindung.auftrag({ art: "fuehreAus", text: sql }),
    zieheAb: () => anbindung.auftrag({ art: "zieheAb", ziel: abzug }),
    takt: () => kind.kill("SIGUSR2"),
    ruf: (pfad, optionen) => abrufMitFrist(`${basis}${pfad}`, optionen),
    hartBeenden: () => beende(kind, "SIGKILL"),
  };
}

export const minutenEreignis = ({ callId, angenommen }) => ({
  id: `ue_voice_${callId}`,
  kind: "voice_minute",
  call_id: callId,
  quantity: MINUTEN,
  cost_cents: KEINE_CENT,
  occurred_at: angenommen,
});
