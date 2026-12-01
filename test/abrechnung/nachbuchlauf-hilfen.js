import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STDIN_FUER_ELTERNWAECHTER } from "../gemeinsam/elternwaechter.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BASE_ENV, OWNER_TEST_NUMBER, ROOT, elFakeFuerStart } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, makePgStoreMitSperre } from "../pg-helpers.js";
import { neuePglite } from "../pglite-helfer.js";

export const MANDANT_A = "tenant_nachbuch_a";
export const MANDANT_B = "tenant_nachbuch_b";
export const MINUTEN = 5;
export const KOSTEN_CENT = 100;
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

const vorStunden = (stunden) => new Date(Date.parse(JETZT) - stunden * MS_JE_STUNDE).toISOString();

export async function offenerAnruf(speicher, { mandant = MANDANT_A, endeVorStunden = 1, kosten = KOSTEN_CENT, beendet = true } = {}) {
  const call = speicher.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Test", tenantId: mandant, provider: "telnyx" });
  await speicher.persistCall(call.id);
  const ende = vorStunden(endeVorStunden);
  await speicher.markAnswered(call.id);
  await speicher.trueUpAnsweredAt(call.id, new Date(Date.parse(ende) - MINUTEN * MS_JE_MINUTE).toISOString());
  if (beendet) await speicher.setCallEndedAt(call.id, "completed", ende);
  if (kosten !== null) {
    speicher.addVoiceUsageCostCents(mandant, kosten);
    await speicher.recordCallEstimatedCostCents(call.id, { costCents: kosten, chargeAnchors: { spendMonthKey: "2026-09", periodKey: "2026-09" } });
  }
  await speicher.drainFlushes();
  return { callId: call.id, mandant, ende };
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
  speicher.load().numbers.push({ id: "num_nachbuchlauf", ...OWNER_TEST_NUMBER, tenantId: BOOTSTRAP_TENANT_ID, status: "active", providerNumberId: null });
  speicher.save();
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

async function auftragAn(kind, auftrag) {
  const antwort = once(kind, "message", { signal: AbortSignal.timeout(FRIST_MS) });
  kind.send(auftrag);
  const [{ ergebnis, fehler }] = await antwort;
  assert.equal(fehler, undefined);
  return ergebnis;
}

export async function warteBis(pruefung, ausgabe) {
  const frist = AbortSignal.timeout(FRIST_MS);
  while (!(await pruefung())) {
    assert.equal(frist.aborted, false, `Erwartung nicht eingetreten:\n${ausgabe()}`);
    await new Promise((weiter) => setImmediate(weiter));
  }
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
  let text = "";
  const sammeln = (teil) => {
    text += teil;
  };
  kind.stdout.on("data", sammeln);
  kind.stderr.on("data", sammeln);
  const ausgabe = () => text;
  const lies = (mandant, sql, werte) => auftragAn(kind, { art: "lies", mandant, text: sql, werte });
  await warteBis(() => {
    assert.equal(kind.exitCode, null, text);
    return BEREIT.test(text);
  }, ausgabe);
  const basis = `http://127.0.0.1:${BEREIT.exec(text)[1]}`;
  const anrufZeile = async ({ mandant, callId }) => (await lies(mandant, ANRUF_SQL, [mandant, callId]))[0];
  return {
    ausgabe,
    anrufZeile,
    ereignisse: ({ mandant, callId }) => lies(mandant, EREIGNISSE_SQL, [mandant, callId]),
    nutzung: async (mandant) => (await lies(mandant, NUTZUNG_SQL, [mandant]))[0].cent,
    abgerechnet: (anruf) => warteBis(async () => (await anrufZeile(anruf)).abgerechnet, ausgabe),
    fuehreAus: (sql) => auftragAn(kind, { art: "fuehreAus", text: sql }),
    zieheAb: () => auftragAn(kind, { art: "zieheAb", ziel: abzug }),
    takt: () => kind.kill("SIGUSR2"),
    ruf: (pfad, optionen) => abrufMitFrist(`${basis}${pfad}`, optionen),
    hartBeenden: () => beende(kind, "SIGKILL"),
  };
}

export const minutenEreignis = ({ callId, ende }) => ({
  id: `ue_voice_${callId}`,
  kind: "voice_minute",
  call_id: callId,
  quantity: MINUTEN,
  cost_cents: KOSTEN_CENT,
  occurred_at: ende,
});
