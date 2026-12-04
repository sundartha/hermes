import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitZweiHermesAufPostgres, postgresVorhanden, zeilenBis } from "../anrufe/hermes-mit-postgres.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { JETZT, KOSTEN_CENT, MINUTEN, MS_JE_MINUTE, zahlungsUmgebung } from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HALTEPUNKT = 6760;
const CALL_ID = "call_kosten_zwei_instanzen";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
    started_at, answered_at, ended_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_kosten_zwei', 'outbound', 'completed', '+4915112345678', '+4915199999999', 'Test',
    $3, $3, $4, 600, 'telnyx')`;
const NUTZUNG_SQL = `INSERT INTO usage (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`;
const HALTEFUNKTION_SQL = `CREATE FUNCTION warte_an_nutzung() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN PERFORM pg_advisory_xact_lock(${HALTEPUNKT}); RETURN NEW; END $$`;
const HALTETRIGGER_SQL = `CREATE TRIGGER halt_an_nutzung BEFORE UPDATE ON usage
  FOR EACH ROW EXECUTE FUNCTION warte_an_nutzung()`;
const AM_HALTEPUNKT_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks WHERE locktype = 'advisory'
  AND objid = ${HALTEPUNKT} AND NOT granted`;
const AN_ZEILENSPERRE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event <> 'advisory'`;
const STAND_SQL = `SELECT c.estimated_cost_cents::int AS kosten, c.billed_at IS NOT NULL AS abgerechnet,
  u.spend_month_cost_cents::int AS nutzung FROM call c JOIN usage u ON u.tenant_id = c.tenant_id WHERE c.id = $1`;

const abschliessen = (instanz) =>
  abrufMitFrist(`${instanz.localUrl}/voice/status?callId=${CALL_ID}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });

test(
  "Zwei Instanzen schließen denselben Anruf verschränkt ab; die zweite wartet auf die Zeilensperre und beide buchen zusammen genau einmal",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiHermesAufPostgres(t, { env: zahlungsUmgebung({}), mandantGepinnt: true }, async ({ a, b, sql }) => {
      const ende = JETZT;
      const beginn = new Date(Date.parse(ende) - MINUTEN * MS_JE_MINUTE).toISOString();
      await sql(NUTZUNG_SQL, [BOOTSTRAP_TENANT_ID]);
      await sql(ANRUF_SQL, [CALL_ID, BOOTSTRAP_TENANT_ID, beginn, ende]);
      await sql(HALTEFUNKTION_SQL);
      await sql(HALTETRIGGER_SQL);
      const halter = new pg.Client({ connectionString: process.env.HERMES_TEST_POSTGRES_URL });
      await halter.connect();
      const zaehle = async (abfrage) => (await sql(abfrage)).rows[0].anzahl;
      try {
        await sql("SELECT pg_advisory_lock($1)", [HALTEPUNKT]);
        const antworten = [abschliessen(a), abschliessen(b)];
        await zeilenBis(
          async () => ({ amHaltepunkt: await zaehle(AM_HALTEPUNKT_SQL), anZeilensperre: await zaehle(AN_ZEILENSPERRE_SQL) }),
          ({ amHaltepunkt, anZeilensperre }) => amHaltepunkt === 1 && anZeilensperre >= 1,
        );
        await sql("SELECT pg_advisory_unlock($1)", [HALTEPUNKT]);
        await Promise.all(antworten);
        await zeilenBis(
          async () => (await sql(STAND_SQL, [CALL_ID])).rows,
          (zeilen) => zeilen[0].abgerechnet,
        );
      } finally {
        await halter.end();
      }

      assert.deepEqual((await sql(STAND_SQL, [CALL_ID])).rows, [{ kosten: KOSTEN_CENT, abgerechnet: true, nutzung: KOSTEN_CENT }]);
    });
  },
);
