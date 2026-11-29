import { test } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";
import { makeCallFinish } from "../../src/telephony/call-finish.js";
import { billThunk } from "../../src/telephony/call-termination.ts";
import { makeMetering } from "../../src/billing/metering.js";

const throwing = (label) => () => {
  throw new Error(`${label} nicht erwartet`);
};

test("6138: ein beendeter Anruf wird auch dann abgerechnet, wenn zwischen Ende und Abrechnung ein Flush lief", async () => {
  const db = await neuePglite();
  const runner = { withClient: (fn) => fn({ query: (sql, params) => db.query(sql, params), exec: (sql) => db.exec(sql) }) };
  const pgStore = makePgStore(runner);
  await pgStore.init();
  const store = { ...pgStore, withStoreLock: async (fn) => fn() };
  const { finishCall } = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: true, smsCostCents: 0 }, privacy: {} },
    metering: makeMetering({ store }),
    messaging: throwing("messaging"),
    summarizeCall: throwing("summarizeCall"),
    planSummarySms: throwing("planSummarySms"),
    audit: throwing("audit"),
  });
  const call = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  call.answeredAt = "2026-01-01T00:00:00.000Z";
  store.setCallEndedAt(call.id, "completed", "2026-01-01T00:05:00.000Z");
  await store.save();
  await store.drainFlushes();

  await billThunk(finishCall, store, call.id)();

  assert.ok(store.usageOf(BOOTSTRAP_TENANT_ID).costCents > 0);
});
