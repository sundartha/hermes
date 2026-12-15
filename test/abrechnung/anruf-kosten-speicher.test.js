import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { legeMandantAn, makePgStore, makePgTestStore, pflichtSchreibwegeVon } from "../pg-helpers.js";

const MANDANT = "tenant_anruf_kosten";
const KOSTEN_CENT = 100;
const ZEITRAUM = "2026-08-31";
const ANRUF_SQL = `SELECT estimated_cost_cents::int AS kosten, estimated_cost_spend_month_key AS monat,
  estimated_cost_period_key AS zeitraum FROM call WHERE id = $1`;
const NUTZUNG_SQL = `SELECT spend_month_cost_cents::int AS cent, spend_month_key AS monat FROM usage WHERE tenant_id = $1`;
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";

async function aufbau() {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  const call = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Test", tenantId: MANDANT, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.drainFlushes();
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  await db.query("UPDATE usage SET budget_period_key = $2 WHERE tenant_id = $1", [MANDANT, ZEITRAUM]);
  const buchen = (speicher) => pflichtSchreibwegeVon(speicher).bucheAnrufKosten;
  return { store, db, runner, callId: call.id, buchen };
}

const eingabe = (callId) => ({ callId, tenantId: MANDANT, costCents: KOSTEN_CENT });

async function zeilen(db, callId) {
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  return {
    anruf: (await db.query(ANRUF_SQL, [callId])).rows[0],
    nutzung: (await db.query(NUTZUNG_SQL, [MANDANT])).rows[0],
  };
}

test("Die Buchung belegt Anrufzeile und Nutzung in einem Zug, mit den Ankern der Nutzungszeile, und zieht den Spiegel nach", async () => {
  const { store, db, callId, buchen } = await aufbau();

  assert.equal(await buchen(store)(eingabe(callId)), true);

  const { anruf, nutzung } = await zeilen(db, callId);
  assert.match(nutzung.monat, /^\d{4}-\d{2}$/);
  assert.deepEqual(anruf, { kosten: KOSTEN_CENT, monat: nutzung.monat, zeitraum: ZEITRAUM });
  assert.equal(nutzung.cent, KOSTEN_CENT);
  assert.equal(store.usageOf(MANDANT).spendMonthCostCents, KOSTEN_CENT);
  const gespiegelt = await store.leseCall(callId);
  assert.deepEqual(
    [gespiegelt.estimatedCostCents, gespiegelt.estimatedCostSpendMonthKey, gespiegelt.estimatedCostPeriodKey],
    [KOSTEN_CENT, nutzung.monat, ZEITRAUM],
  );
  await store.drainFlushes();
  assert.equal((await zeilen(db, callId)).nutzung.cent, KOSTEN_CENT);
});

test("Eine zweite Instanz bucht denselben Anruf nicht noch einmal und übernimmt Kosten und Anker der Zeile", async () => {
  const { store, db, runner, callId, buchen } = await aufbau();
  await buchen(store)(eingabe(callId));
  const zweite = makePgStore(runner);
  await zweite.init();
  await zweite.leseCall(callId);

  assert.equal(await buchen(zweite)(eingabe(callId)), false);

  const { anruf, nutzung } = await zeilen(db, callId);
  assert.equal(nutzung.cent, KOSTEN_CENT);
  const gespiegelt = await zweite.leseCall(callId);
  assert.deepEqual(
    [gespiegelt.estimatedCostCents, gespiegelt.estimatedCostSpendMonthKey, gespiegelt.estimatedCostPeriodKey],
    [KOSTEN_CENT, anruf.monat, ZEITRAUM],
  );
  assert.equal(await buchen(store)(eingabe(callId)), false);
  assert.equal((await zeilen(db, callId)).nutzung.cent, KOSTEN_CENT);
});

test("Ein Anruf ohne Zeile in der Datenbank wird abgelehnt und belastet die Nutzung nicht", async () => {
  const { db, store, buchen } = await aufbau();

  await assert.rejects(buchen(store)(eingabe("call_unbekannt")), /Anruf nicht in der Datenbank/);

  assert.equal((await zeilen(db, "call_unbekannt")).nutzung.cent, 0);
});

test("Eine Instanz ohne die Anrufzeile im Speicher bucht den Anruf genau einmal und wirft nicht", async () => {
  const { store, db, runner, callId, buchen } = await aufbau();
  const zweite = makePgStore(runner);
  await zweite.init();

  assert.equal(await buchen(zweite)(eingabe(callId)), true);

  assert.equal((await zeilen(db, callId)).nutzung.cent, KOSTEN_CENT);
  assert.equal((await zeilen(db, callId)).anruf.kosten, KOSTEN_CENT);
  assert.equal(zweite.usageOf(MANDANT).spendMonthCostCents, KOSTEN_CENT);
  assert.equal(await buchen(store)(eingabe(callId)), false);
  assert.equal((await zeilen(db, callId)).nutzung.cent, KOSTEN_CENT);
});

test("Ein zweiter Abschluss desselben Anrufs zieht den Nutzungsspiegel nicht noch einmal nach", async () => {
  const { store, runner, callId, buchen } = await aufbau();
  const zweite = makePgStore(runner);
  await zweite.init();
  await zweite.leseCall(callId);
  await buchen(store)(eingabe(callId));
  const vorher = zweite.usageOf(MANDANT).spendMonthCostCents;

  assert.equal(await buchen(zweite)(eingabe(callId)), false);

  assert.equal(zweite.usageOf(MANDANT).spendMonthCostCents, vorher);
});

test("Nicht buchbare Kosten eines Anrufs werden verworfen und mit der Quelle bucheAnrufKosten und dem Mandanten gemeldet", async () => {
  const { store, db, callId, buchen } = await aufbau();
  const meldungen = mock.method(console, "error", () => {});

  try {
    await buchen(store)({ callId, tenantId: MANDANT, costCents: -1 });
  } finally {
    meldungen.mock.restore();
  }

  assert.ok(meldungen.mock.calls.some((aufruf) => String(aufruf.arguments[0]).includes(`kante=bucheAnrufKosten tenant:${MANDANT} `)));
  assert.equal((await zeilen(db, callId)).nutzung.cent, 0);
});
