import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const KUNDE = "t_tsql_kunde";
const FREMD = "t_tsql_fremd";
const ZIEL = "+4915112349921";

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) =>
  db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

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

const texteImAnruf = async (store, callId) => (await store.leseCall(callId)).transcript.map((zeile) => zeile.text);

async function zeilenInDatenbank(db, tenantId, callId) {
  await setzeKontext(db, tenantId);
  const { rows } = await db.query(`SELECT role, text FROM transcript_segment WHERE call_id = $1 ORDER BY id`, [callId]);
  return rows;
}

test("TRANSKRIPT-1: eine Zeile von Instanz A steht nach dem Warten in der Datenbank und ist bei Instanz B sichtbar", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Guten Tag");
  await a.addTranscript(call.id, "caller", "Hallo");
  assert.deepEqual(await zeilenInDatenbank(db, KUNDE, call.id), [
    { role: "agent", text: "Guten Tag" },
    { role: "caller", text: "Hallo" },
  ]);
  const angehaengt = await b.attachActiveCall(call.id);
  assert.deepEqual(
    angehaengt.transcript.map(({ role, text }) => ({ role, text })),
    [
      { role: "agent", text: "Guten Tag" },
      { role: "caller", text: "Hallo" },
    ],
  );
});

test("TRANSKRIPT-2: Mandant Fremd sieht die Zeilen nicht, auch wenn die Verbindung mit fremdem Kontext schreibt", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await setzeKontext(db, FREMD);
  await a.addTranscript(call.id, "agent", "Vertraulich");
  assert.deepEqual(await zeilenInDatenbank(db, FREMD, call.id), []);
  assert.deepEqual(await zeilenInDatenbank(db, BOOTSTRAP_TENANT_ID, call.id), []);
  assert.deepEqual(await zeilenInDatenbank(db, KUNDE, call.id), [{ role: "agent", text: "Vertraulich" }]);
});

test("TRANSKRIPT-3: eine Regieanweisung in eckigen Klammern steht nicht im gespeicherten Transkript", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Hallo [laughs] Welt");
  assert.deepEqual(await zeilenInDatenbank(db, KUNDE, call.id), [{ role: "agent", text: "Hallo Welt" }]);
});

test("TRANSKRIPT-3b: ein spaeteres Schreiben am selben Anruf legt eine schon gespeicherte Zeile nicht doppelt an", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Guten Tag");
  await a.recordCostProfile(call.id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  assert.deepEqual(await zeilenInDatenbank(db, KUNDE, call.id), [{ role: "agent", text: "Guten Tag" }]);
});

test("TRANSKRIPT-4: Loeschen leert die Datenbank auch fuer Zeilen, die eine andere Instanz geschrieben hat", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Eins");
  await b.attachActiveCall(call.id);
  await a.addTranscript(call.id, "caller", "Zwei");
  await b.purgeTranscript(call.id);
  assert.deepEqual(await zeilenInDatenbank(db, KUNDE, call.id), []);
  assert.deepEqual((await b.leseCall(call.id)).transcript, []);
});

async function mitUnerreichbaremTranskript(db, arbeit) {
  await db.exec("ALTER TABLE transcript_segment RENAME TO transcript_segment_versteckt");
  await arbeit();
  await db.exec("ALTER TABLE transcript_segment_versteckt RENAME TO transcript_segment");
}

test("TRANSKRIPT-5: scheitert das Speichern einer Zeile, erfaehrt es der Aufrufer, und nur die frueheren Zeilen stehen im Anruf", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Bleibt");
  await mitUnerreichbaremTranskript(db, () => assert.rejects(a.addTranscript(call.id, "caller", "Geht nicht")));
  assert.deepEqual(await texteImAnruf(a, call.id), ["Bleibt"]);
});

test("TRANSKRIPT-5b: scheitert das Loeschen des Transkripts, erfaehrt es der Aufrufer, und die Zeilen stehen noch da", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Bleibt");
  await mitUnerreichbaremTranskript(db, () => assert.rejects(a.purgeTranscript(call.id)));
  assert.deepEqual(await texteImAnruf(a, call.id), ["Bleibt"]);
});

test("TRANSKRIPT-8: scheitert das Schreiben, verschwindet genau diese Zeile und der Fehler kommt an", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Vorher");
  const kaputt = a.addTranscript(call.id, "caller", `Kaputt${String.fromCharCode(0)}`);
  const gut = a.addTranscript(call.id, "caller", "Danach");
  await assert.rejects(kaputt);
  await gut;
  assert.deepEqual(await texteImAnruf(a, call.id), ["Vorher", "Danach"]);
  assert.deepEqual(
    (await zeilenInDatenbank(db, KUNDE, call.id)).map((zeile) => zeile.text),
    ["Vorher", "Danach"],
  );
});

async function zeileHinterWartenderSicherung(a, callId, text) {
  const sicherung = a.markAnswered(callId);
  const schreiben = a.addTranscript(callId, "caller", text);
  return { sicherung, schreiben };
}

test("TRANSKRIPT-9: eine schon wartende Sicherung schreibt die noch unbestaetigte Zeile nicht zusaetzlich", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  const { sicherung, schreiben } = await zeileHinterWartenderSicherung(a, call.id, "Guten Tag");
  await schreiben;
  await sicherung;
  await a.persistCall(call.id);
  assert.deepEqual(
    (await zeilenInDatenbank(db, KUNDE, call.id)).map((zeile) => zeile.text),
    ["Guten Tag"],
  );
});

test("TRANSKRIPT-10: scheitert das Schreiben hinter einer wartenden Sicherung, steht die Zeile weder im Anruf noch in der Datenbank", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  const { sicherung, schreiben } = await zeileHinterWartenderSicherung(a, call.id, `Kaputt${String.fromCharCode(0)}`);
  await assert.rejects(schreiben);
  await sicherung;
  await a.persistCall(call.id);
  assert.deepEqual(await texteImAnruf(a, call.id), []);
  assert.deepEqual(await zeilenInDatenbank(db, KUNDE, call.id), []);
});
