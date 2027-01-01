import { test } from "node:test";
import assert from "node:assert/strict";

import { runnerWieNodePostgres } from "../gemeinsam/bigint-als-text.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const PERIODE_ENDE = 1_900_000_000;
const PERIODE_START = 1_897_000_000;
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

async function instanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

const db = await testdatenbankAlsRolleOhneSuperuser();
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

test("das frisch aus der Datenbank gelesene Abo liefert die drei Zeitpunkte als Zahl", async () => {
  const { abo } = await speicher.aboGelesen(TENANT);
  assert.deepStrictEqual(zeitpunkte(abo), ERWARTET);
});
