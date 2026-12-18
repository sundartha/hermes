import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import pg from "pg";

import { starteAnrufstartAttrappe } from "../anrufe/elevenlabs-anrufstart-attrappe.js";
import { postgresAenderungen, starteAnAnbieter } from "../anrufe/hermes-mit-postgres.js";
import { POSTGRES_VARIABLE, mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { JETZT, MINUTEN, MS_JE_MINUTE, minutenEreignis, zahlungsUmgebung } from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const ALTE_SCHAETZUNG_CENT = 100;
const UHR = pathToFileURL("test/abrechnung/nachbuchlauf-uhr.js").href;
const CALL_ID = "call_zwei_instanzen";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
    started_at, answered_at, ended_at, max_duration_s, provider, estimated_cost_cents)
  VALUES ($1, $2, 'tok_zwei_instanzen', 'outbound', 'completed', '+4915112345678', '+4915199999999', 'Test',
    $3, $3, $4, 600, 'telnyx', $5)`;
const NUTZUNG_SQL = `INSERT INTO usage (tenant_id, spend_month_cost_cents) VALUES ($1, $2)
  ON CONFLICT (tenant_id) DO UPDATE SET spend_month_cost_cents = EXCLUDED.spend_month_cost_cents`;
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'INSERT INTO usage_event%'`;
const EREIGNISSE_SQL = `SELECT id, kind, call_id, quantity::int AS quantity, cost_cents::int AS cost_cents, occurred_at
  FROM usage_event WHERE call_id = $1 ORDER BY id`;
const STAND_SQL = `SELECT c.billed_at IS NOT NULL AS abgerechnet, u.spend_month_cost_cents::int AS cent
  FROM call c JOIN usage u ON u.tenant_id = c.tenant_id WHERE c.id = $1`;
const ZEITPLAN_SQL = "SELECT cron FROM pgboss.schedule WHERE name = 'zeitplan_sprachminute-nachbuchen'";

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function offenenAnrufAnlegen(verwaltung) {
  const ende = JETZT;
  const beginn = new Date(Date.parse(ende) - MINUTEN * MS_JE_MINUTE).toISOString();
  await verwaltung.query(NUTZUNG_SQL, [BOOTSTRAP_TENANT_ID, ALTE_SCHAETZUNG_CENT]);
  await verwaltung.query(ANRUF_SQL, [CALL_ID, BOOTSTRAP_TENANT_ID, beginn, ende, ALTE_SCHAETZUNG_CENT]);
  return { callId: CALL_ID, ende, angenommen: beginn };
}

async function datenbankMitAnbieter(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const anbieter = await starteAnrufstartAttrappe({ t });
  t.after(() => anbieter.schliessen());
  return { starte: (umgebung) => starteAnAnbieter({ ...db, t }, anbieter, umgebung), adresse: db.adresse };
}

async function gleichzeitigNachbuchen({ t, aenderungen, sperren, starte, verwaltung, sperre }) {
  await sperre.query("BEGIN; LOCK TABLE usage_event IN SHARE MODE");
  const instanzen = await Promise.all([starte(), starte()]);
  const ersteZeile = async (sql, werte) => {
    const { rows } = await verwaltung.query(sql, werte);
    return rows[0];
  };
  const wartende = async () => (await ersteZeile(WARTENDE_SQL)).anzahl;
  try {
    await warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await wartende()) === instanzen.length);
    await sperre.query("COMMIT");
    const abgerechnet = async () => (await ersteZeile(STAND_SQL, [CALL_ID])).abgerechnet;
    await warteBis(t, { quellen: [aenderungen] }, abgerechnet);
    await warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await wartende()) === 0);
  } finally {
    await sperre.query("ROLLBACK");
    await Promise.all(instanzen.map((instanz) => instanz.stop()));
  }
  return instanzen.map((instanz) => instanz.stdout);
}

test(
  "Zwei Instanzen auf derselben Datenbank buchen denselben offenen Anruf gleichzeitig genau einmal nach",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const aufbau = await datenbankMitAnbieter(t);
    if (!aufbau) return;
    const umgebung = zahlungsUmgebung({ NODE_OPTIONS: `--import=${UHR}`, NACHBUCHLAUF_JETZT: JETZT });
    const starte = () => aufbau.starte(umgebung);
    await (await starte()).stop();
    await mitVerbindung(adminAdresse(aufbau.adresse), async (verwaltung) => {
      const anruf = await offenenAnrufAnlegen(verwaltung);
      const aenderungen = await postgresAenderungen(t, aufbau.adresse);
      const sperren = await sperrAenderungen(t, aufbau.adresse);
      const sperre = new pg.Client({ connectionString: adminAdresse(aufbau.adresse) });
      await sperre.connect();
      let ausgaben;
      try {
        ausgaben = await gleichzeitigNachbuchen({ t, aenderungen, sperren, starte, verwaltung, sperre });
      } finally {
        await sperre.end();
      }

      assert.deepEqual((await verwaltung.query(EREIGNISSE_SQL, [CALL_ID])).rows, [minutenEreignis(anruf)]);
      assert.deepEqual((await verwaltung.query(STAND_SQL, [CALL_ID])).rows, [{ abgerechnet: true, cent: ALTE_SCHAETZUNG_CENT }]);
      for (const ausgabe of ausgaben) assert.doesNotMatch(ausgabe, /\[billing\] nachbuchen:/);
    });
  },
);

test(
  "Mit pgboss legt der Start den Zeitplan sprachminute-nachbuchen mit dem Takt der Konfiguration an",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const aufbau = await datenbankMitAnbieter(t);
    if (!aufbau) return;
    const srv = await aufbau.starte({ QUEUE_BACKEND: "pgboss", COST_TRUING_SWEEP_INTERVAL_MS: "7200000" });
    t.after(() => srv.stop());
    const { rows } = await mitVerbindung(adminAdresse(aufbau.adresse), (verwaltung) => verwaltung.query(ZEITPLAN_SQL));

    assert.deepEqual(rows, [{ cron: "0 */2 * * *" }]);
  },
);
