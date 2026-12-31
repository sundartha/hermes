import assert from "node:assert/strict";
import { test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_7826_kunde";
const ZIEL = "+4915112347826";
const NETZ_ENDE = "2030-01-02T03:04:05.000Z";

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitKunde() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return { db, a: await neueInstanz(db) };
}

async function legeAn(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555007826", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await store.persistCall(call.id);
  return call.id;
}

async function zeile(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(
    `SELECT status, ended_at, failure_reason, consults, consult_polled_at_ms FROM call WHERE id = $1`,
    [callId],
  );
  return rows[0];
}

test("Anrufende: Endzeitpunkt des Netzes und Grund stehen auf der Zeile, auch wenn der Grund nur ueber das Ende kommt", async () => {
  const { db, a } = await mitKunde();
  const callId = await legeAn(a);
  const beendet = await a.beendeAnrufMitGrund(callId, "failed", { endedAt: NETZ_ENDE, grund: "busy" });
  const danach = await zeile(db, callId);
  assert.equal(danach.status, "failed");
  assert.equal(danach.ended_at, NETZ_ENDE);
  assert.equal(danach.failure_reason, "busy", "der Grund aus dem Ende steht auf der Zeile");
  assert.equal(beendet.failureReason, "busy");
});

test("Anrufende: ein spaeteres Ende mit anderem Grund laesst den ersten Grund auf Zeile und Rueckgabe", async () => {
  const { db, a } = await mitKunde();
  const callId = await legeAn(a);
  await a.recordFailureReason(callId, "max-duration");
  const beendet = await a.endCallRecord(callId, "failed", { grund: "busy" });
  assert.equal(beendet.failureReason, "max-duration", "die Rueckgabe behaelt den ersten Grund");
  assert.equal((await zeile(db, callId)).failure_reason, "max-duration");
});

test("Anrufende: ein Ende ohne Grund laesst den vorhandenen Grund in der Rueckgabe", async () => {
  const { a } = await mitKunde();
  const callId = await legeAn(a);
  await a.recordFailureReason(callId, "max-duration");
  const beendet = await a.endCallRecord(callId, "completed");
  assert.equal(beendet.failureReason, "max-duration", "die Rueckgabe behaelt den vorhandenen Grund");
});

test("Anrufende: ein Ende ohne Grund auf einem Anruf ohne Grund laesst den Grund leer", async () => {
  const { db, a } = await mitKunde();
  const callId = await legeAn(a);
  const beendet = await a.endCallRecord(callId, "completed");
  assert.strictEqual(beendet.failureReason, null, "ein Ende ohne Grund setzt keinen Grund");
  assert.equal((await zeile(db, callId)).failure_reason, null);
});

test("Anrufende: ein zweites Ende auf einen beendeten Anruf erfindet keinen Grund", async () => {
  const { db, a } = await mitKunde();
  const callId = await legeAn(a);
  await a.endCallRecord(callId, "completed");
  const zweites = await a.endCallRecord(callId, "failed", { grund: "busy" });
  assert.equal(zweites.status, "completed");
  assert.equal(zweites.failureReason ?? null, null, "ein zweites Ende setzt keinen Grund");
  assert.equal((await zeile(db, callId)).failure_reason, null);
});

test("Anrufende: Rueckgabe und Kopie der Instanz zeigen nach dem Ende dieselben Werte wie die Zeile", async () => {
  const { db, a } = await mitKunde();
  const callId = await legeAn(a);
  await a.emitConsult(callId, ["Passt Donnerstag?"]);
  assert.equal((await a.leseCall(callId)).status, "active", "Testaufbau: die Instanz hat den laufenden Anruf gelesen");
  const beendet = await a.endCallRecord(callId, "failed", { grund: "busy" });
  const gespeichert = await zeile(db, callId);
  for (const [herkunft, anruf] of [["Rueckgabe", beendet], ["Kopie", await a.leseCall(callId)]]) {
    assert.equal(anruf.status, "failed", `${herkunft}: Status nach dem Ende`);
    assert.equal(anruf.endedAt, gespeichert.ended_at, `${herkunft}: Endzeitpunkt wie auf der Zeile`);
    assert.equal(anruf.consults[0].status, "expired", `${herkunft}: offene Rueckfrage ist verfallen`);
    assert.equal(anruf.failureReason, "busy", `${herkunft}: Fehlergrund wie auf der Zeile`);
  }
});

test("Anrufende: eine Instanz ohne Kopie vermerkt den Abruf einer Rueckfrage auf der Zeile", async () => {
  const { db, a } = await mitKunde();
  const b = await neueInstanz(db);
  const callId = await legeAn(a);
  steuereTestUhr({ art: "anhalten" });
  await b.noteConsultPoll(callId);
  assert.equal(Number((await zeile(db, callId)).consult_polled_at_ms), jetztMs(), "der Abrufzeitpunkt steht auf der Zeile");
});
