import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_anzeige_lesen";
const ZIEL = "+4915112349966";

async function neueInstanz(db) {
  const store = makePgStore({ withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }) });
  await store.init();
  return store;
}

async function datenbankMitKunde() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return db;
}

async function gespeicherterAnruf(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await store.persistCall(call.id);
  return call;
}

async function vonAndererInstanzBeendet() {
  const db = await datenbankMitKunde();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const { id } = await gespeicherterAnruf(a);
  await b.leseCall(id);
  await b.endCallRecord(id, "completed");
  return { a, id };
}

async function abfrage(store, callId) {
  const tenant = {
    requestTenant: () => KUNDE,
    requireTenant: () => KUNDE,
    tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId,
  };
  const app = express();
  app.use(makeReadRoutes({ store, config: {}, audit: () => {}, tenant }));
  const http = await new Promise((listening) => {
    const server = app.listen(0, () => listening(server));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${http.address().port}/api/calls/${callId}`);
    return { status: antwort.status, body: antwort.headers.get("content-type")?.includes("json") ? await antwort.json() : {} };
  } finally {
    await new Promise((closed) => http.close(closed));
  }
}

test("Zeigt die Abfrage einen Anruf, den die andere Instanz beendet hat, bewacht diese Instanz ihn danach nicht mehr", async () => {
  const { a, id } = await vonAndererInstanzBeendet();
  assert.equal(a.anrufHierBewacht(id), true, "Ausgangslage: die anlegende Instanz bewacht den Anruf noch");
  assert.equal((await abfrage(a, id)).status, 200);
  assert.equal(a.anrufHierBewacht(id), false);
});

test("Hat die andere Instanz einen Anruf beendet, gilt er auch beim Lesen für Rückfragen und Fristen auf dieser Instanz als beendet", async () => {
  const { a, id } = await vonAndererInstanzBeendet();
  assert.equal((await a.leseCallUngebunden(id)).status, "completed");
});

test("Weicht die Kopie eines beendeten Anrufs von der Datenbank ab, sieht der Kunde in jedem Feld den Stand der Datenbank", async () => {
  const db = await datenbankMitKunde();
  const a = await neueInstanz(db);
  const call = await gespeicherterAnruf(a);
  await a.endCallRecord(call.id, "completed");
  Object.assign(call, { summary: "Eigene Zusammenfassung", failureReason: "eigener_grund", answeredAt: "2026-11-22T18:51:00.000Z", endedAt: "2026-11-22T19:00:00.000Z" });
  await genauEineZeileAendern(
    db,
    call.id,
    "status = 'failed', summary = 'Fremde Zusammenfassung', failure_reason = 'fremder_grund', answered_at = '2026-11-22T18:52:00.000Z', ended_at = '2026-11-22T19:30:00.000Z'",
  );
  const { status, summary, failureReason, answeredAt, endedAt } = (await abfrage(a, call.id)).body;
  assert.deepEqual(
    { status, summary, failureReason, answeredAt, endedAt },
    { status: "failed", summary: "Fremde Zusammenfassung", failureReason: "fremder_grund", answeredAt: "2026-11-22T18:52:00.000Z", endedAt: "2026-11-22T19:30:00.000Z" },
  );
});

test("Weicht die Kopie eines laufenden Anrufs von der Datenbank ab, sieht der Kunde den Stand der Datenbank", async () => {
  const db = await datenbankMitKunde();
  const a = await neueInstanz(db);
  const call = await gespeicherterAnruf(a);
  (await a.leseCall(call.id)).summary = "Eigene Zusammenfassung";
  await genauEineZeileAendern(db, call.id, "summary = 'Fremde Zusammenfassung', answered_at = '2026-11-22T18:59:00.000Z'");
  const { status, summary, answeredAt } = (await abfrage(a, call.id)).body;
  assert.deepEqual({ status, summary, answeredAt }, { status: "active", summary: "Fremde Zusammenfassung", answeredAt: "2026-11-22T18:59:00.000Z" });
});

test("Fehlt der Anruf in der Datenbank, bekommt der Kunde 404 und nicht den Stand der Kopie", async () => {
  const db = await datenbankMitKunde();
  const a = await neueInstanz(db);
  const { id } = await gespeicherterAnruf(a);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  assert.equal((await db.query(`DELETE FROM call WHERE id = $1 RETURNING id`, [id])).rows.length, 1);
  const antwort = await abfrage(a, id);
  assert.equal(antwort.status, 404);
  assert.equal(antwort.body.status, undefined);
});

async function genauEineZeileAendern(db, callId, zuweisung) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  const geaendert = await db.query(`UPDATE call SET ${zuweisung} WHERE id = $1 RETURNING id`, [callId]);
  assert.equal(geaendert.rows.length, 1);
}
