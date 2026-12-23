import { test } from "node:test";
import assert from "node:assert/strict";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const PERIODE_ENDE = 1_900_000_000;
const PERIODE_START = 1_897_000_000;
const INT8 = 20;
const ERWARTET = {
  currentPeriodEnd: PERIODE_ENDE,
  currentPeriodStart: PERIODE_START,
  endetAm: PERIODE_ENDE,
};
const zeitpunkte = ({ currentPeriodEnd, currentPeriodStart, endetAm }) => ({
  currentPeriodEnd,
  currentPeriodStart,
  endetAm,
});

function bigintAlsTextWieNodePostgres(ergebnis) {
  for (const feld of ergebnis.fields ?? []) {
    if (feld.dataTypeID !== INT8) continue;
    for (const zeile of ergebnis.rows) {
      if (zeile[feld.name] !== null && zeile[feld.name] !== undefined)
        zeile[feld.name] = String(zeile[feld.name]);
    }
  }
  return ergebnis;
}

function runnerWieNodePostgres(db) {
  const client = {
    query: async (text, params) => bigintAlsTextWieNodePostgres(await db.query(text, params)),
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

const db = await pgliteAlsRolleOhneSuperuser();
const runner = runnerWieNodePostgres(db);
await instanz(runner);
const TENANT = "t_abo_zahl";
await db.query(
  `INSERT INTO tenant (id, status, owner_name, first_name) VALUES ($1, 'active', 'Mandant Test', 'Mandant')`,
  [TENANT],
);
const speicher = await instanz(runner);
await speicher.setTenantSubscription(TENANT, {
  currentPeriodEnd: PERIODE_ENDE,
  currentPeriodStart: PERIODE_START,
  endetAm: PERIODE_ENDE,
  cancelAtPeriodEnd: true,
});
await speicher.drainFlushes();

test("Gegenprobe: der Treiber liefert die BIGINT-Spalte des Periodenendes als Text", async () => {
  const roh = await runner.withClient((client) =>
    client.query(`SELECT stripe_current_period_end, stripe_endet_am FROM tenant WHERE id = $1`, [
      TENANT,
    ]),
  );
  assert.equal(typeof roh.rows[0].stripe_current_period_end, "string");
  assert.equal(typeof roh.rows[0].stripe_endet_am, "string");
});

test("nach dem Setzen liefert das Abo Periodenende, Periodenbeginn und Abo-Ende als Zahl", async () => {
  assert.deepStrictEqual(zeitpunkte((await speicher.tenantSubscription(TENANT))), ERWARTET);
});

test("das frisch aus der Datenbank gelesene Abo liefert die drei Zeitpunkte als Zahl", async () => {
  const { abo } = await speicher.aboGelesen(TENANT);
  assert.deepStrictEqual(zeitpunkte(abo), ERWARTET);
});
