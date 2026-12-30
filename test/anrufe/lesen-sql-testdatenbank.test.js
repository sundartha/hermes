import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_lesen_kunde";
const FREMD = "t_lesen_fremd";
const ZIEL = "+4915112349944";

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitKunden(db) {
  await neueInstanz(db);
  for (const id of [KUNDE, FREMD]) {
    await setzeKontext(db, id);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [id]);
  }
  return neueInstanz(db);
}

async function legeAn(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await store.persistCall(call.id);
  return call;
}

test("LESEN-1: Instanz B findet einen Anruf von Instanz A ueber leseCall aus der Datenbank", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  const gelesen = await b.leseCall(call.id);
  assert.equal(gelesen.id, call.id);
  assert.equal(gelesen.tenantId, KUNDE);
  assert.equal(gelesen.to, ZIEL);
});

test("LESEN-2: Instanz A bekommt fuer einen eigenen Anruf die Werte der Zeile", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  const gelesen = await a.leseCall(call.id);
  assert.deepEqual(
    { id: gelesen.id, status: gelesen.status, tenantId: gelesen.tenantId },
    { id: call.id, status: "active", tenantId: KUNDE },
  );
});

test("LESEN-3: ein unbekannter Anruf liefert null, auch auf einer Verbindung mit fremdem Mandanten-Kontext", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await setzeKontext(db, FREMD);
  assert.equal(await b.leseCall("call_unbekannt"), null);
  assert.equal((await b.leseCall(call.id)).tenantId, KUNDE);
});

test("LESEN-4: ein Lesefehler der Datenbank wirft und gilt nicht als nicht gefunden", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  for (const kennung of [call.id, "call_unbekannt"]) await assert.rejects(b.leseCall(kennung), { message: stoerung.meldung }, kennung);
  await stoerung.beheben();
});
