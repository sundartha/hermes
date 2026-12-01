import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_ende_grund_nur_ende";
const ZIEL = "+4915112346792";
const ENDE = "2030-01-02T03:04:05.000Z";
const FLUSH_FELDER = ["status", "ended_at", "failure_reason"];

const FLUSH_QUELLE = readFileSync(new URL("../../src/store/pg.js", import.meta.url), "utf8")
  .split("async function schreibeAnrufZeile")[1]
  .split("DO UPDATE SET")[1]
  .split("\n");

const flushZeile = (feld) => FLUSH_QUELLE.find((zeile) => zeile.trimStart().startsWith(`${feld}=`)).trim().replace(/,$/, "");

const OHNE_FLUSH_ENDE = (text) =>
  FLUSH_FELDER.reduce((sql, feld) => sql.replace(flushZeile(feld), `${feld}=call.${feld}`), text);

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(OHNE_FLUSH_ENDE(text), params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitKunden(db) {
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return neueInstanz(db);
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

test("Ende-Grund allein: der Flush-Wortlaut kommt aus pg.js und wird fuer jedes Feld des Endes gefunden", () => {
  for (const feld of FLUSH_FELDER) assert.match(flushZeile(feld), new RegExp(`^${feld}=`));
  assert.equal(OHNE_FLUSH_ENDE(FLUSH_FELDER.map(flushZeile).join("\n")), FLUSH_FELDER.map((feld) => `${feld}=call.${feld}`).join("\n"));
});

test("Ende-Grund allein: ohne den Flush schreibt endCallRecord Status und Grund in einem Statement", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const store = await mitKunden(db);
  const call = await legeAn(store);
  store.recordFailureReason(call.id, "busy");
  await store.endCallRecord(call.id, "failed");
  assert.deepEqual(await zeile(db, call.id), { status: "failed", failure_reason: "busy" });
});

test("Ende-Grund allein: ohne den Flush schreibt setCallEndedAt Status und Grund in einem Statement", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const store = await mitKunden(db);
  const call = await legeAn(store);
  store.recordFailureReason(call.id, "busy");
  await store.setCallEndedAt(call.id, "failed", ENDE);
  assert.deepEqual(await zeile(db, call.id), { status: "failed", failure_reason: "busy" });
});
