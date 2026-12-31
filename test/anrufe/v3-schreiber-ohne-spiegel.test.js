import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_v3_kunde";
const ABSENDER = "+4930555000377";
const ZIEL = "+4915112349977";

const kontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

const runnerFuer = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function aufbau() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await kontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const b = await neueInstanz(db);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.endCallRecord(call.id, "completed");
  return { db, b, callId: call.id };
}

async function zeile(db, callId) {
  await kontext(db, KUNDE);
  const { rows } = await db.query(
    `SELECT billed_at, actual_cost_micro_cents, cost_trued_source, cost_trued_at FROM call WHERE id = $1`,
    [callId],
  );
  return rows[0];
}

async function transkript(db, callId) {
  await kontext(db, KUNDE);
  const { rows } = await db.query(`SELECT role, text FROM transcript_segment WHERE call_id = $1 ORDER BY id`, [callId]);
  return rows;
}

test("V3-1: markBilled schreibt die Zeile eines Anrufs, den nur die Datenbank kennt", async () => {
  const { db, b, callId } = await aufbau();
  await b.markBilled(callId);
  const gelesen = await zeile(db, callId);
  assert.ok(gelesen.billed_at);
});

test("V3-2: addTranscript schreibt die Transkriptzeile eines Anrufs, den nur die Datenbank kennt", async () => {
  const { db, b, callId } = await aufbau();
  await b.addTranscript(callId, "callee", "Hallo von B");
  assert.deepEqual(await transkript(db, callId), [{ role: "callee", text: "Hallo von B" }]);
});

test("V3-3: ein Lesefehler laesst den Schreiber ablehnen, die Zeile bleibt unveraendert", async (t) => {
  const { db, b, callId } = await aufbau();
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  await assert.rejects(b.markBilled(callId), { message: stoerung.meldung });
  await assert.rejects(b.addTranscript(callId, "callee", "verloren"), { message: stoerung.meldung });
  await stoerung.beheben();
  assert.equal((await zeile(db, callId)).billed_at, null);
  assert.deepEqual(await transkript(db, callId), []);
});

test("V3-4: ein Anruf, den es nicht gibt, wird weder geschrieben noch geloescht, und niemand bekommt einen Fehler", async () => {
  const { db, b } = await aufbau();
  assert.equal(await b.addTranscript("call_gibt_es_nicht", "callee", "x"), undefined);
  assert.equal(await b.purgeTranscript("call_gibt_es_nicht"), undefined);
  const { call } = { call: await b.markBilled("call_gibt_es_nicht") };
  assert.ok(!call?.billedAt);
  await kontext(db, KUNDE);
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM transcript_segment`);
  assert.equal(rows[0].n, 0);
});

test("V3-5: purgeTranscript loescht die Zeilen eines Anrufs, den nur die Datenbank kennt", async () => {
  const { db, b, callId } = await aufbau();
  await b.addTranscript(callId, "callee", "weg damit");
  assert.equal((await transkript(db, callId)).length, 1);
  await b.purgeTranscript(callId);
  assert.deepEqual(await transkript(db, callId), []);
});

test("V3-6: purgeTranscript loescht auch, wenn die zweite Instanz den Anruf vorher nie gelesen hat", async () => {
  const { db, b } = await aufbau();
  const a2 = await neueInstanz(db);
  const call = a2.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a2.persistCall(call.id);
  await a2.addTranscript(call.id, "callee", "nur in der Datenbank");
  assert.equal((await transkript(db, call.id)).length, 1);
  await b.purgeTranscript(call.id);
  assert.deepEqual(await transkript(db, call.id), []);
});
