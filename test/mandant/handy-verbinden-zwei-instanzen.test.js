import assert from "node:assert/strict";
import { test } from "node:test";

import { adminAdresse, mitZweiHermesAufPostgres, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { ABGEWIESEN, GESPRAECH, HANDY_UMGEBUNG, anmeldenAls, fensterOeffnen, gemerkt, rufeAn } from "../helpers/handy-verbinden.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const GRENZE = { timeout: 240_000 };
const ERSTES_HANDY = "+4915112345678";
const ZWEITES_HANDY = "+4915187654321";
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%handy_anrufer%'`;

async function bisBeideWarten(t, sql) {
  while ((await sql(WARTENDE_SQL)).rows[0].anzahl < 2) {
    t.signal.throwIfAborted();
  }
}

test("Rufen nach dem Klick zwei Handys gleichzeitig bei zwei Instanzen an, wird genau eines abgewiesen und gemerkt", GRENZE, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, { env: HANDY_UMGEBUNG, mandantGepinnt: false }, async ({ a, b, db, sql }) => {
    const cookie = await anmeldenAls(sql, BOOTSTRAP_TENANT_ID);
    const { rows } = await sql("SELECT e164 FROM number WHERE tenant_id = $1", [BOOTSTRAP_TENANT_ID]);
    const an = rows[0].e164;
    await fensterOeffnen(a, cookie);

    const [erstes, zweites] = await mitVerbindung(adminAdresse(db.adresse), async (sperre) => {
      await sperre.query("BEGIN");
      await sperre.query("SELECT id FROM tenant WHERE id = $1 FOR UPDATE", [BOOTSTRAP_TENANT_ID]);
      const anrufe = Promise.all([rufeAn(a, { von: ERSTES_HANDY, an }), rufeAn(b, { von: ZWEITES_HANDY, an })]);
      await bisBeideWarten(t, sql);
      await sperre.query("COMMIT");
      return anrufe;
    });

    assert.deepEqual([erstes, zweites].toSorted(), [ABGEWIESEN, GESPRAECH]);
    const abgewiesenes = erstes === ABGEWIESEN ? ERSTES_HANDY : ZWEITES_HANDY;
    assert.deepEqual(await gemerkt(b, cookie), { stand: "gesehen", nummer: abgewiesenes });
  });
});
