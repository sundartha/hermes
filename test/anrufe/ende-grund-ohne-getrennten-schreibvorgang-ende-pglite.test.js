import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_ende_grund_nur_ende";
const ZIEL = "+4915112346792";
const ENDE = "2030-01-02T03:04:05.000Z";
const FLUSH_ZEILE = /^(\s*)(status|ended_at|failure_reason)=CASE[^\n]*,$/gm;
const FLUSH_ANWEISUNG = /INSERT INTO call\b[\s\S]*ON CONFLICT \(id\) DO UPDATE SET/;

const ohneFlushEnde = (text, gestrichen) => {
  if (!FLUSH_ANWEISUNG.test(text)) return text;
  return text.replace(FLUSH_ZEILE, (_zeile, einzug, feld) => {
    gestrichen.push(feld);
    return `${einzug}${feld}=call.${feld},`;
  });
};

const runnerFuer = (db, gestrichen) => ({
  withClient: (fn) =>
    fn({ query: (text, params) => db.query(ohneFlushEnde(text, gestrichen), params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db, gestrichen = []) {
  const store = makePgStore(runnerFuer(db, gestrichen));
  await store.init();
  return store;
}

async function mitKunden(db, gestrichen) {
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return neueInstanz(db, gestrichen);
}

async function legeAn(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await store.persistCall(call.id);
  return call;
}

async function zeile(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT status, failure_reason FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

test("Ende-Grund allein: ohne den Flush schreibt endCallRecord Status und Grund in einem Statement", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const gestrichen = [];
  const store = await mitKunden(db, gestrichen);
  const call = await legeAn(store);
  store.recordFailureReason(call.id, "busy");
  await store.endCallRecord(call.id, "failed");
  assert.deepEqual([...new Set(gestrichen)].toSorted(), ["ended_at", "failure_reason", "status"]);
  assert.deepEqual(await zeile(db, call.id), { status: "failed", failure_reason: "busy" });
});

test("Ende-Grund allein: ohne den Flush schreibt setCallEndedAt Status und Grund in einem Statement", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const gestrichen = [];
  const store = await mitKunden(db, gestrichen);
  const call = await legeAn(store);
  store.recordFailureReason(call.id, "busy");
  await store.setCallEndedAt(call.id, "failed", ENDE);
  assert.deepEqual([...new Set(gestrichen)].toSorted(), ["ended_at", "failure_reason", "status"]);
  assert.deepEqual(await zeile(db, call.id), { status: "failed", failure_reason: "busy" });
});
