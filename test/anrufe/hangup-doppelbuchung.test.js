import { test } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";
import { makeCallFinish, billThunk } from "../../src/anrufe/eingang.ts";
import { makeMetering } from "../../src/billing/eingang.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";

const ANSWERED_AT = "2026-01-01T00:00:00.000Z";
const ENDED_AT = "2026-01-01T00:05:00.000Z";
const DOMESTIC_FROM = "+4915112345678";
const DOMESTIC_TO = "+4915199999999";

async function oeffneStore(db) {
  const runner = {
    withClient: (fn) =>
      fn({ query: (sql, params) => db.query(sql, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

function throwing(label) {
  return () => {
    throw new Error(`${label} haette im Fruehe-Return-Zweig nicht laufen duerfen`);
  };
}

function verdrahteFinishCall(pgStore) {
  const store = { ...pgStore, withStoreLock: async (fn) => fn() };
  const callFinish = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: true, smsCostCents: 0 }, privacy: {} },
    metering: makeMetering({ store }),
    messaging: throwing("messaging"),
    summarizeCall: throwing("summarizeCall"),
    planSummarySms: throwing("planSummarySms"),
    audit: throwing("audit"),
  });
  return { store, finishCall: callFinish.finishCall };
}

async function seedeBeendetenCall(store) {
  const call = store.createCall({
    direction: "outbound",
    from: DOMESTIC_FROM,
    to: DOMESTIC_TO,
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  call.answeredAt = ANSWERED_AT;
  await store.setCallEndedAt(call.id, "completed", ENDED_AT);
  return call;
}

const EINMAL_GEBUCHT = Object.freeze({ budgetCents: 0, meterBelege: 1 });

const SPRACHMINUTEN_BELEGE_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = $2";

async function buchungsachsen(db, store, callId) {
  const [{ anzahl }] = (await db.query(SPRACHMINUTEN_BELEGE_SQL, [callId, USAGE_EVENT_KIND.VOICE_MINUTE])).rows;
  return {
    budgetCents: (await store.usageOf(BOOTSTRAP_TENANT_ID)).costCents,
    meterBelege: anzahl,
  };
}

const auflegeEreignis = (store, finishCall, callId) => billThunk(finishCall, store, callId);

test("Positiv-Kontrolle: EIN Auflege-Ereignis bucht auf beiden Wegen genau einmal", async () => {
  const db = await neuePglite();
  const store0 = await oeffneStore(db);
  const { store, finishCall } = verdrahteFinishCall(store0);
  const call = await seedeBeendetenCall(store);

  await auflegeEreignis(store, finishCall, call.id)();

  assert.deepEqual(
    await buchungsachsen(db, store, call.id),
    EINMAL_GEBUCHT,
    "genau ein Beleg voice_minute und beim Auflegen keine Cent-Schätzung auf den Kosten des Mandanten",
  );
  assert.ok((await store.leseCall(call.id)).billedAt, "der Bucht-Riegel steht nach der Buchung");
});

test("(a) sequenziell: dasselbe Auflege-Ereignis zweimal nacheinander bucht nicht doppelt", async () => {
  const db = await neuePglite();
  const store0 = await oeffneStore(db);
  const { store, finishCall } = verdrahteFinishCall(store0);
  const call = await seedeBeendetenCall(store);

  await auflegeEreignis(store, finishCall, call.id)();
  await auflegeEreignis(store, finishCall, call.id)();

  assert.deepEqual(await buchungsachsen(db, store, call.id), EINMAL_GEBUCHT);
});

test("(b) nebenlaeufig: zwei gleichzeitige Auflege-Ereignisse buchen nicht doppelt", async () => {
  const db = await neuePglite();
  const store0 = await oeffneStore(db);
  const { store, finishCall } = verdrahteFinishCall(store0);
  const call = await seedeBeendetenCall(store);

  await Promise.all([
    auflegeEreignis(store, finishCall, call.id)(),
    auflegeEreignis(store, finishCall, call.id)(),
  ]);

  assert.deepEqual(await buchungsachsen(db, store, call.id), EINMAL_GEBUCHT);
});

test("(c) ueber Prozessgrenzen: nach einem Neustart bucht dasselbe Auflege-Ereignis nicht erneut", async () => {
  const db = await neuePglite();
  const ersterProzess = verdrahteFinishCall(await oeffneStore(db));
  const call = await seedeBeendetenCall(ersterProzess.store);

  await auflegeEreignis(ersterProzess.store, ersterProzess.finishCall, call.id)();
  await ersterProzess.store.schreibvorgaengeAbwarten();

  const zweiterProzess = verdrahteFinishCall(await oeffneStore(db));
  assert.equal(
    (await zweiterProzess.store.leseCall(call.id))._finished,
    undefined,
    "der In-Prozess-Marker ueberlebt den Neustart nicht - nur billedAt kann hier riegeln",
  );

  await auflegeEreignis(zweiterProzess.store, zweiterProzess.finishCall, call.id)();

  assert.deepEqual(await buchungsachsen(db, zweiterProzess.store, call.id), EINMAL_GEBUCHT);
});
