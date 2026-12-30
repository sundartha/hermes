import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_anzeige_bruecke";
const ZIEL = "+4915112349977";
const GRUND = "el_nicht_angenommen";

const runner = (db) => ({ withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }) });

async function neueInstanz(db) {
  const store = makePgStore(runner(db));
  await store.init();
  return store;
}

async function abfrage(store, callId) {
  const tenant = { requestTenant: () => KUNDE, requireTenant: () => KUNDE, tenantOwnsCall: (call, id) => call.tenantId === id };
  const app = express();
  app.use(makeReadRoutes({ store, config: {}, audit: () => {}, tenant }));
  const http = await new Promise((listening) => {
    const server = app.listen(0, () => listening(server));
  });
  try {
    return (await (await abrufMitFrist(`http://127.0.0.1:${http.address().port}/api/calls/${callId}`)).json());
  } finally {
    await new Promise((closed) => http.close(closed));
  }
}

async function abbruchAufBVorRueckfallAufA(rueckfallStatus, endeAufB = "cancelled") {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await b.leseCall(call.id);
  await b.endCallRecord(call.id, endeAufB);
  await a.recordFailureReason(call.id, GRUND);
  await a.endCallRecord(call.id, rueckfallStatus);
  return { a, b, id: call.id, db };
}

test("Anzeige: Instanz B bricht ab, bevor der Rueckfall auf A failed setzt -> A zeigt den Stand der Zeile: cancelled mit dem Grund der Zeile", async () => {
  const { a, b, id, db } = await abbruchAufBVorRueckfallAufA("failed");
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  const zeile = await db.query(`SELECT status, failure_reason FROM call WHERE id = $1`, [id]);
  assert.equal(zeile.rows[0].status, "cancelled");
  const body = await abfrage(a, id);
  assert.equal(body.status, "cancelled", "die Route zeigt den Status der Zeile, nicht den der Kopie");
  assert.equal(body.endedAt, (await b.leseCallUngebunden(id)).endedAt);
  assert.equal(body.failureReason ?? null, zeile.rows[0].failure_reason, "die Route zeigt den Grund der Zeile");
});

test("Anzeige: Zeile cancelled, Kopie completed -> die Route zeigt cancelled wie die Zeile", async () => {
  const { a, id } = await abbruchAufBVorRueckfallAufA("completed");
  assert.equal((await abfrage(a, id)).status, "cancelled", "die Route zeigt den Status der Zeile, nicht den der Kopie");
});

test("Anzeige: Zeile failed, Kopie failed -> die Route zeigt failed mit dem Fehlergrund", async () => {
  const { a, id } = await abbruchAufBVorRueckfallAufA("failed", "failed");
  const body = await abfrage(a, id);
  assert.equal(body.status, "failed");
  assert.equal(body.failureReason, GRUND);
});
