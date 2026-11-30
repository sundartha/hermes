import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import {
  anrufAnBis,
  hoechstdauerFaellig,
  hoechstdauerGespeichert,
  mandantenAbruf,
  mitHermesAufPostgresMitMandanten,
  neueAnrufe,
  postgresVorhanden,
  zeilenBis,
} from "./hermes-mit-postgres.js";

const HTTP_OK = 200;
const FRIST_GRUND = "max-duration-cap";
const FREMDER_GRUND = "busy";
const FREMDES_ENDE_AT = "2030-01-02T03:04:05.000Z";

const ENV = Object.freeze({ FRISTEN_TAKT_MS: "40", BUDGET_WATCHDOG_INTERVAL_MS: "600000" });
const KUNDE = Object.freeze({ id: "t_ende_grund_a", sub: "ende-grund-a", e164: "+4930555006761" });
const ANDERER = Object.freeze({ id: "t_ende_grund_b", sub: "ende-grund-b", e164: "+4930555006762" });

const NUR_GRUND_ABLEHNEN_SQL = `CREATE FUNCTION nur_grund_ablehnen() RETURNS trigger AS $$ BEGIN
  IF NEW.failure_reason IS DISTINCT FROM OLD.failure_reason
    AND to_jsonb(NEW) - 'failure_reason' = to_jsonb(OLD) - 'failure_reason' THEN
    RAISE EXCEPTION 'Schreiben nur des Grunds abgelehnt';
  END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER nur_grund_ablehnen BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION nur_grund_ablehnen()`;
const GRUND_AN_LAUFENDER_ZEILE_SQL = "UPDATE call SET failure_reason = $2 WHERE to_e164 = $1 AND status = 'active'";
const FREMDES_ENDE_SQL = `UPDATE call SET status = 'completed', answered_at = $2, ended_at = $2, failure_reason = $3
  WHERE to_e164 = $1 AND status = 'active'`;
const ENDE_SQL = "SELECT status, failure_reason FROM call WHERE to_e164 = $1";
const BLOCKIERTE_SQL = "SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))";

const gestartet = (anruf) => Boolean(anruf.konversation);

async function laufenderAnruf({ kunde, sql }, to) {
  assert.equal((await kunde.rufeAn(to)).status, HTTP_OK);
  const anruf = await anrufAnBis(sql, { ziel: to, genug: gestartet });
  await hoechstdauerGespeichert(sql, to);
  return anruf;
}

async function datenbankAdresse(sql) {
  const adresse = new URL(process.env[POSTGRES_VARIABLE]);
  adresse.pathname = `/${(await sql("SELECT current_database() AS name")).rows[0].name}`;
  return adresse.href;
}

async function mitGesperrterZeile(sql, to, arbeit) {
  const halter = new pg.Client({ connectionString: await datenbankAdresse(sql) });
  await halter.connect();
  try {
    await halter.query("BEGIN");
    const gesperrt = await halter.query("SELECT pg_backend_pid() AS pid FROM call WHERE to_e164 = $1 FOR UPDATE", [to]);
    assert.equal(gesperrt.rowCount, 1);
    const ergebnis = await arbeit(gesperrt.rows[0].pid);
    await halter.query("COMMIT");
    return ergebnis;
  } finally {
    await halter.end();
  }
}

async function angezeigterStatus(kunde, callId) {
  const antwort = await kunde.hole(`/api/calls/${callId}`);
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).status;
}

async function endeWaehrendDasSpeichernHaengt(t, { vorher = async () => {}, waehrenddessen = async () => {} } = {}) {
  const { ziel } = neueAnrufe();
  let zeile;
  await mitHermesAufPostgresMitMandanten(t, { env: ENV, mandanten: [KUNDE, ANDERER] }, async ({ srv, sql }) => {
    const [kunde, anderer] = [KUNDE, ANDERER].map(({ sub }) => mandantenAbruf(srv, sub));
    const [endet, gesperrt, ausloeser] = [ziel(), ziel(), ziel()];
    const anruf = await laufenderAnruf({ kunde, sql }, endet);
    await laufenderAnruf({ kunde, sql }, gesperrt);
    await vorher(sql, endet);
    await sql(NUR_GRUND_ABLEHNEN_SQL);
    const { speichern } = await mitGesperrterZeile(sql, gesperrt, async (halter) => {
      const antwort = anderer.rufeAn(ausloeser);
      await zeilenBis(async () => (await sql(BLOCKIERTE_SQL, [halter])).rows, (blockierte) => blockierte.length > 0);
      await hoechstdauerFaellig(sql, endet);
      await zeilenBis(() => angezeigterStatus(kunde, anruf.id), (status) => status !== "active");
      await waehrenddessen(sql, endet);
      return { speichern: antwort };
    });
    assert.equal((await speichern).status, HTTP_OK);
    [zeile] = await zeilenBis(
      async () => (await sql(ENDE_SQL, [endet])).rows,
      ([gelesen]) => gelesen.status !== "active",
    );
  });
  return zeile;
}

const fremdesEnde = (grund) => async (sql, to) => {
  assert.equal((await sql(FREMDES_ENDE_SQL, [to, FREMDES_ENDE_AT, grund])).rowCount, 1, "die Zeile war noch active");
};

test("Ende traegt den Grund: ueberholt das Speichern das Ende und lehnt die Datenbank den einzelnen Grund ab, steht max-duration-cap an der beendeten Zeile", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  assert.deepEqual(await endeWaehrendDasSpeichernHaengt(t), { status: "completed", failure_reason: FRIST_GRUND });
});

test("Ende traegt den Grund: steht an der laufenden Zeile schon ein Grund, behaelt das Speichern, das den Anruf beendet, ihn", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const vorher = (sql, to) => sql(GRUND_AN_LAUFENDER_ZEILE_SQL, [to, FREMDER_GRUND]);
  assert.deepEqual(await endeWaehrendDasSpeichernHaengt(t, { vorher }), { status: "completed", failure_reason: FREMDER_GRUND });
});

test("Ende traegt den Grund: hat eine andere Instanz den Anruf ohne Grund beendet, haengt das Speichern keinen Grund an", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const zeile = await endeWaehrendDasSpeichernHaengt(t, { waehrenddessen: fremdesEnde(null) });
  assert.deepEqual(zeile, { status: "completed", failure_reason: null });
});

test("Ende traegt den Grund: hat eine andere Instanz den Anruf mit einem Grund beendet, behaelt das Speichern ihn", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const zeile = await endeWaehrendDasSpeichernHaengt(t, { waehrenddessen: fremdesEnde(FREMDER_GRUND) });
  assert.deepEqual(zeile, { status: "completed", failure_reason: FREMDER_GRUND });
});
