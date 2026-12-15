import assert from "node:assert/strict";
import { test } from "node:test";

import { makePostgresBudgetReserve } from "../../src/store.js";
import { BOOTSTRAP_TENANT_ID, makePgTestStore, nutzungAuffrischenVon } from "../pg-helpers.js";

const TENANT = BOOTSTRAP_TENANT_ID;
const DECKE_CENT = 100;
const CFG = Object.freeze({
  budgetMonthEnabled: false,
  platformSpendCapCents: 100,
  platformSpendWarnPercent: 50,
});
const JULI = "2026-07-15T10:00:00.000Z";
const ANRUF_RESERVE_CENT = 30;
const RESERVE_ABLAUF_S = 600;
const RESERVE_ZEILE_SQL = "SELECT cents::int AS cents FROM budget_reservierung WHERE call_id = $1";

async function speicher() {
  const { store } = await makePgTestStore();
  store.setTenantBudget(TENANT, { budgetCents: DECKE_CENT, hardCapCents: DECKE_CENT });
  return store;
}

async function speicherMitAnrufReserve(callId) {
  const { store, runner } = await makePgTestStore();
  store.setTenantBudget(TENANT, { budgetCents: DECKE_CENT, hardCapCents: DECKE_CENT });
  const reserve = await makePostgresBudgetReserve(runner);
  const angelegt = await reserve.reservieren({
    callId,
    tenantId: TENANT,
    cents: ANRUF_RESERVE_CENT,
    capCents: DECKE_CENT,
    ablaufS: RESERVE_ABLAUF_S,
    cfg: CFG,
  });
  assert.deepEqual(angelegt, { reserviert: true });
  const reserveZeilen = async () => (await runner.withClient((client) => client.query(RESERVE_ZEILE_SQL, [callId]))).rows;
  return { store, reserveZeilen };
}

const rest = (store) => store.tenantBudgetSnapshot(TENANT, CFG).remainingCents;

test("Reserve im PG-Pfad: was die Datenbank nicht mehr als offen fuehrt, haelt der Prozess nicht zurueck", async () => {
  const store = await speicher();
  assert.equal(store.tryReserveOutboundBudget(TENANT, 60, CFG), true);
  assert.equal(rest(store), 40);
  assert.equal(await nutzungAuffrischenVon(store.load(), TENANT), true);
  assert.equal(rest(store), DECKE_CENT);
  assert.equal(store.reservationOf(TENANT), 0);
});

test("Reserve im PG-Pfad: Reservieren und Freigeben je Cent und je Anruf", async () => {
  const anruf = { id: "call_reserve_spiegel", tenantId: TENANT };
  const { store, reserveZeilen } = await speicherMitAnrufReserve(anruf.id);
  assert.equal(store.tryReserveOutboundBudget(TENANT, 30, CFG), true);
  assert.equal(store.tryReserveOutboundBudget(TENANT, 30, CFG), true);
  assert.equal(rest(store), 40);
  assert.equal(store.reservationOf(TENANT), 60);
  assert.equal(store.releaseOutboundReserveCents(TENANT, 20), true);
  assert.equal(rest(store), 60);
  assert.equal(store.releaseOutboundReserveCents(TENANT, Number.NaN), false);
  assert.equal(store.releaseOutboundReserveCents(TENANT, -5), false);
  assert.equal(rest(store), 60);
  assert.deepEqual(await reserveZeilen(), [{ cents: ANRUF_RESERVE_CENT }]);
  assert.equal(await store.releaseOutboundReserve(anruf), true, "die Reserve des Anrufs aus budget_reservierung wird freigegeben");
  assert.deepEqual(await reserveZeilen(), [], "nach der Freigabe fuehrt budget_reservierung keine Zeile zum Anruf");
  assert.equal(rest(store), 90, "die Freigabe gibt den Betrag aus budget_reservierung frei");
  assert.equal(await store.releaseOutboundReserve(anruf), false, "die zweite Freigabe findet keine Zeile mehr");
  assert.equal(rest(store), 90);
  assert.equal(await store.releaseOutboundReserve({ tenantId: TENANT, reserveCents: 0 }), false);
  assert.equal(await store.releaseOutboundReserve(null), false);
  assert.equal(store.releaseOutboundReserveCents(TENANT, 500), true);
  assert.equal(rest(store), DECKE_CENT);
  assert.equal(store.reservationOf(TENANT), 0);
});

test("Reserve im PG-Pfad: ungueltige oder zu hohe Summe wird abgelehnt und hinterlaesst nichts", async () => {
  const store = await speicher();
  assert.equal(store.tryReserveOutboundBudget(TENANT, Number.NaN, CFG), false);
  assert.equal(store.tryReserveOutboundBudget(TENANT, DECKE_CENT + 1, CFG), false);
  assert.equal(store.tryReserveOutboundBudget(TENANT, DECKE_CENT, CFG), true);
  assert.equal(rest(store), 0);
  assert.equal(store.reservationOf(TENANT), DECKE_CENT);
});

test("Reserve im PG-Pfad: die Plattform-Warnung zaehlt die offene Reserve mit", async () => {
  const store = await speicher();
  assert.equal(store.claimPlatformSpendWarning(CFG, JULI), null);
  assert.equal(store.tryReserveOutboundBudget(TENANT, 60, CFG), true);
  assert.deepEqual(store.claimPlatformSpendWarning(CFG, JULI), { totalCents: 60, monthKey: "2026-07" });
});
