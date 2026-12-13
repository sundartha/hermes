import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { JETZT, KOSTEN_CENT, MINUTEN, MS_JE_MINUTE, zahlungsUmgebung } from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const CALL_ID = "call_kosten_zwei_instanzen";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
    started_at, answered_at, ended_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_kosten_zwei', 'outbound', 'completed', '+4915112345678', '+4915199999999', 'Test',
    $3, $3, $4, 600, 'telnyx')`;
const NUTZUNG_SQL = `INSERT INTO usage (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`;
const MERKER_SQL = `CREATE TABLE halt_merker (erledigt boolean NOT NULL)`;
const MERKER_ANLEGEN_SQL = `INSERT INTO halt_merker VALUES (false)`;
const merkerRechteSql = (rolle) => `GRANT SELECT, UPDATE ON halt_merker TO ${rolle}`;
const HALTEFUNKTION_SQL = `CREATE FUNCTION warte_an_nutzung() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF (SELECT erledigt FROM halt_merker) THEN RETURN NEW; END IF;
    UPDATE halt_merker SET erledigt = true;
    WHILE NOT EXISTS (SELECT 1 FROM pg_locks l WHERE NOT l.granted AND l.pid <> pg_backend_pid()
      AND pg_backend_pid() = ANY(pg_blocking_pids(l.pid))) LOOP
      PERFORM pg_sleep(0.005);
    END LOOP;
    RETURN NEW;
  END $$`;
const HALTETRIGGER_SQL = `CREATE TRIGGER halt_an_nutzung BEFORE UPDATE ON usage
  FOR EACH ROW EXECUTE FUNCTION warte_an_nutzung()`;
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
    const optionen = { env: zahlungsUmgebung({}), mandantGepinnt: true, aenderungen: true };
    await mitZweiHermesAufPostgres(t, optionen, async ({ a, b, sql, db, aenderungen }) => {
      const ende = JETZT;
      const beginn = new Date(Date.parse(ende) - MINUTEN * MS_JE_MINUTE).toISOString();
      await sql(NUTZUNG_SQL, [BOOTSTRAP_TENANT_ID]);
      await sql(ANRUF_SQL, [CALL_ID, BOOTSTRAP_TENANT_ID, beginn, ende]);
      await sql(MERKER_SQL);
      await sql(MERKER_ANLEGEN_SQL);
      await sql(merkerRechteSql(db.rolle));
      await sql(HALTEFUNKTION_SQL);
      await sql(HALTETRIGGER_SQL);
      await Promise.all([abschliessen(a), abschliessen(b)]);
      await warteBis(t, { quellen: [aenderungen] }, async () => {
        const zeilen = (await sql(STAND_SQL, [CALL_ID])).rows;
        return zeilen[0]?.abgerechnet ? zeilen : null;
      });

      assert.deepEqual((await sql(STAND_SQL, [CALL_ID])).rows, [{ kosten: KOSTEN_CENT, abgerechnet: true, nutzung: KOSTEN_CENT }]);
    });
  },
);
