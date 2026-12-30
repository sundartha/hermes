import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { neueTestdatenbank } from "../testdatenbank.js";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { makePgTestStore } from "../pg-helpers.js";

const ERSTER_MANDANT = "t_erste_ausleihe";
const ZWEITER_MANDANT = "t_zweite_ausleihe";
const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const MANDANT_LESEN = "SELECT current_setting('app.current_tenant') AS mandant";

const abgeben = () => new Promise((fertig) => setImmediate(fertig));

async function mandantVon(client) {
  const { rows } = await client.query(MANDANT_LESEN);
  return rows[0].mandant;
}

test("Testdatenbank-Pool: die zweite Ausleihe wartet auf die Freigabe der ersten, deren Mandant bleibt unverfaelscht", async () => {
  poolAufTestdatenbank(await neueTestdatenbank());
  const pool = new pg.Pool({});

  const erste = await pool.connect();
  await erste.query(MANDANT_SETZEN, [ERSTER_MANDANT]);

  let zweiteEingerichtet = false;
  const zweite = pool.connect().then(async (client) => {
    await client.query(MANDANT_SETZEN, [ZWEITER_MANDANT]);
    zweiteEingerichtet = true;
    return client;
  });
  await abgeben();
  const mandantDerErsten = await mandantVon(erste);
  await abgeben();

  assert.equal(zweiteEingerichtet, false, "die zweite Ausleihe darf den Mandanten nicht setzen, solange die erste nicht freigegeben ist");
  assert.equal(mandantDerErsten, ERSTER_MANDANT);

  erste.release();
  const zweiteAusleihe = await zweite;
  assert.equal(await mandantVon(zweiteAusleihe), ZWEITER_MANDANT);
  zweiteAusleihe.release();
});

test("makePgTestStore: eine zweite gleichzeitige Arbeit sieht weder die Datenbankrolle noch den Kunden der offenen Transaktion", async () => {
  const { runner } = await makePgTestStore();
  const rolleUndMandant = async (client) =>
    (await client.query("SELECT current_setting('role') AS rolle, coalesce(current_setting('app.current_tenant', true), '') AS mandant")).rows[0];
  const vorher = await runner.withClient(rolleUndMandant);
  const geoeffnet = Promise.withResolvers();
  const abschliessen = Promise.withResolvers();

  const erste = runner.withClient(async (client) => {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE hermes_system_leser");
    await client.query("SELECT set_config('app.current_tenant', $1, true)", [ERSTER_MANDANT]);
    geoeffnet.resolve();
    await abschliessen.promise;
    await client.query("COMMIT");
  });
  await geoeffnet.promise;
  const zweite = runner.withClient(rolleUndMandant);
  await abgeben();
  abschliessen.resolve();
  await erste;

  assert.deepEqual(await zweite, vorher);
});
