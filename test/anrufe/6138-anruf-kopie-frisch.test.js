import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeReadRoutes } from "../../src/routes/api-read.ts";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6138_frisch";
const ZIEL = "+4915112346138";
const OK = 200;

async function instanz(db, vorSchreiben = async () => {}) {
  const query = async (text, params) => {
    if (/INSERT INTO transcript_segment/i.test(text)) await vorSchreiben();
    return db.query(text, params);
  };
  const store = makePgStore({ withClient: (fn) => fn({ query, exec: (sql) => db.exec(sql) }) });
  await store.init();
  return store;
}

async function zweiInstanzen() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const [a, b] = [await instanz(db), await instanz(db)];
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await b.leseCall(call.id);
  return { a, b, id: call.id };
}

async function anzeige(store, callId) {
  const tenant = { requestTenant: () => KUNDE, requireTenant: () => KUNDE, tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId };
  const app = express();
  app.use(makeReadRoutes({ store, config: {}, audit: () => {}, tenant }));
  const http = await new Promise((listening) => {
    const server = app.listen(0, () => listening(server));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${http.address().port}/api/calls/${callId}`);
    assert.equal(antwort.status, OK);
    return await antwort.json();
  } finally {
    await new Promise((closed) => http.close(closed));
  }
}

test("6138: ändert Instanz A einen laufenden Anruf, zeigt GET /api/calls/:id auf B beim nächsten Abruf Transkriptzeile und Status", async () => {
  const { a, b, id } = await zweiInstanzen();
  assert.equal((await anzeige(b, id)).transcript.length, 0);
  await a.addTranscript(id, "agent", "Guten Tag aus A");
  await a.recordFailureReason(id, "grund_aus_a");
  const gesehen = await anzeige(b, id);
  assert.deepEqual(gesehen.transcript.map((zeile) => zeile.text), ["Guten Tag aus A"]);
  assert.equal(gesehen.failureReason, "grund_aus_a");
  assert.equal(gesehen.status, "active");
});

test("6138: leseCall auf B liefert nach einer Änderung auf A den neuen Stand an Ort und Stelle, und getCall liefert dieselbe aufgefrischte Kopie", async () => {
  const { a, b, id } = await zweiInstanzen();
  await a.addTranscript(id, "agent", "Zeile aus A");
  const gelesen = await b.leseCall(id);
  assert.deepEqual(gelesen.transcript.map((zeile) => zeile.text), ["Zeile aus A"]);
  assert.equal(b.getCall(id), gelesen);
});

test("6138: eine eigene, noch nicht gespeicherte Änderung auf B bleibt beim nächsten Lesen erhalten", async () => {
  const { a, b, id } = await zweiInstanzen();
  const eigen = await b.leseCall(id);
  eigen.summary = "Eigene Zusammenfassung aus B";
  await a.addTranscript(id, "agent", "Zeile aus A");
  const gelesen = await b.leseCall(id);
  assert.equal(gelesen, eigen);
  assert.equal(gelesen.summary, "Eigene Zusammenfassung aus B");
  assert.equal((await anzeige(b, id)).summary, "Eigene Zusammenfassung aus B");
});

test("6138: ein Anruf, den Instanz A angelegt hat, bleibt auf A dieselbe Kopie, auch wenn eine andere Instanz ihn ändert", async () => {
  const { a, b, id } = await zweiInstanzen();
  const eigen = a.getCall(id);
  await b.addTranscript(id, "agent", "Zeile aus B");
  assert.equal(await a.leseCall(id), eigen);
  assert.equal(a.anrufHierBewacht(id), true);
});

test("6138: scheitert das Anhängen einer Transkriptzeile auf B nach einem gleichzeitigen Lesen, bleibt die Zeile aus A in Spiegel und Datenbank", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await instanz(db);
  let freigeben;
  const gesperrt = new Promise((offen) => {
    freigeben = offen;
  });
  const b = await instanz(db, async () => {
    await gesperrt;
    throw new Error("insert_scheitert");
  });
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await a.addTranscript(call.id, "agent", "Zeile 1 aus A");
  await b.leseCall(call.id);
  const anhaengen = b.addTranscript(call.id, "agent", "Zeile aus B").catch(() => {});
  await b.leseCall(call.id);
  freigeben();
  await anhaengen;
  await b.recordFailureReason(call.id, "grund");
  await b.drainFlushes();
  assert.deepEqual((await b.leseCall(call.id)).transcript.map((zeile) => zeile.text), ["Zeile 1 aus A"]);
  const zeilen = await db.query(`SELECT text FROM transcript_segment WHERE call_id = $1`, [call.id]);
  assert.deepEqual(zeilen.rows.map((zeile) => zeile.text), ["Zeile 1 aus A"]);
});

test("6138: ein eigener, beendeter Anruf behält nach Flush und Lesen seine Reserve, die noch nicht freigegeben ist", async () => {
  const { a, id } = await zweiInstanzen();
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Reserve", tenantId: KUNDE, reserveCents: 500 });
  await a.persistCall(call.id);
  await a.setCallEndedAt(call.id, "completed", "2026-01-01T10:00:00.000Z");
  await a.save();
  await a.drainFlushes();
  await a.leseCall(call.id);
  assert.equal(a.getCall(call.id).reserveCents, 500);
  assert.equal(a.getCall(call.id).reserveReleased, false);
  assert.notEqual(id, call.id);
});

test("6138: scheitert das Lesen der Zeile, liefert leseCall die eigene unveränderte Kopie, ohne Kopie bleibt der Fehler", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await instanz(db);
  let ausfall = false;
  const query = async (text, params) => {
    if (ausfall) throw new Error("lesen_scheitert");
    return db.query(text, params);
  };
  const b = makePgStore({ withClient: (fn) => fn({ query, exec: (sql) => db.exec(sql) }) });
  await b.init();
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  const kopie = await b.leseCall(call.id);
  ausfall = true;
  assert.equal(await b.leseCall(call.id), kopie);
  await assert.rejects(b.leseCall("unbekannt_6138"), /lesen_scheitert/);
});

test("6138: bei gleich vielen Transkriptzeilen zeigt die Anzeige die Zeilen aus der Datenbank und die eigene ungeschriebene Zusammenfassung", async () => {
  const { a, b, id } = await zweiInstanzen();
  await a.addTranscript(id, "agent", "Zeile aus A");
  const eigen = await b.leseCall(id);
  eigen.transcript[0].text = "lokal veraendert";
  eigen.summary = "Eigene Zusammenfassung aus B";
  const gesehen = await anzeige(b, id);
  assert.deepEqual(gesehen.transcript.map((zeile) => zeile.text), ["Zeile aus A"]);
  assert.equal(gesehen.summary, "Eigene Zusammenfassung aus B");
});
