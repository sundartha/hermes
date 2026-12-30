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

test("TRANSKRIPT-3: der Text wird wie bisher von Klammern bereinigt, und ein spaeteres Schreiben am selben Anruf legt keine Zeile doppelt an", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Hallo [laughs] Welt");
  await a.recordCostProfile(call.id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  const zeilen = await zeilenInDatenbank(db, KUNDE, call.id);
  assert.equal(zeilen.length, 1);
  assert.deepEqual(await texteImAnruf(a, call.id), [zeilen[0].text]);
  assert.equal(zeilen[0].text, "Hallo Welt");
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

test("TRANSKRIPT-5: ein Schreibfehler wirft und laesst die Zeile weder im Speicher noch als unbekannten Anruf zurueck", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Bleibt");
  await db.exec("ALTER TABLE transcript_segment RENAME TO transcript_segment_versteckt");
  await assert.rejects(a.addTranscript(call.id, "caller", "Geht nicht"));
  await db.exec("ALTER TABLE transcript_segment_versteckt RENAME TO transcript_segment");
  assert.deepEqual(await texteImAnruf(a, call.id), ["Bleibt"]);
  await db.exec("ALTER TABLE transcript_segment RENAME TO transcript_segment_versteckt");
  await assert.rejects(a.purgeTranscript(call.id));
  await db.exec("ALTER TABLE transcript_segment_versteckt RENAME TO transcript_segment");
  assert.deepEqual(await texteImAnruf(a, call.id), ["Bleibt"]);
});

test("TRANSKRIPT-6: ein unbekannter Anruf wird still uebergangen wie bisher", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  await a.addTranscript("call_gibt_es_nicht", "agent", "x");
  await a.purgeTranscript("call_gibt_es_nicht");
});

test("TRANSKRIPT-7: die Zeile des Anrufers steht nach dem bestaetigten Schreiben im Anruf und in der Datenbank", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "caller", "Ich moechte Montag");
  assert.deepEqual(await texteImAnruf(a, call.id), ["Ich moechte Montag"]);
  assert.equal((await zeilenInDatenbank(db, KUNDE, call.id)).length, 1);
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

test("TRANSKRIPT-11: kennt B weniger Zeilen als die Datenbank, laesst ihr naechstes Schreiben am selben Anruf alle Zeilen stehen", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Eins");
  await b.attachActiveCall(call.id);
  await a.addTranscript(call.id, "caller", "Zwei");
  await b.recordCostProfile(call.id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  assert.deepEqual(
    (await zeilenInDatenbank(db, KUNDE, call.id)).map((zeile) => zeile.text),
    ["Eins", "Zwei"],
  );
});

test("TRANSKRIPT-12: hat A eine Zeile durch einen anderen Text ersetzt, bringt das naechste Schreiben von B den alten Text nicht zurueck", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Eins");
  await b.attachActiveCall(call.id);
  await a.purgeTranscript(call.id);
  await a.addTranscript(call.id, "agent", "Neu");
  await b.recordCostProfile(call.id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  assert.deepEqual(
    (await zeilenInDatenbank(db, KUNDE, call.id)).map((zeile) => zeile.text),
    ["Neu"],
  );
});

test("TRANSKRIPT-14: das naechste Schreiben von B legt keine Zeile neu an, die Zeilen von A behalten ihre Kennungen", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Eins");
  await b.attachActiveCall(call.id);
  await a.addTranscript(call.id, "caller", "Zwei");
  await setzeKontext(db, KUNDE);
  const vorher = (await db.query(`SELECT id FROM transcript_segment WHERE call_id = $1 ORDER BY id`, [call.id])).rows;
  await b.recordCostProfile(call.id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  const nachher = (await db.query(`SELECT id FROM transcript_segment WHERE call_id = $1 ORDER BY id`, [call.id])).rows;
  assert.equal(vorher.length, 2);
  assert.deepEqual(nachher, vorher);
});

test("TRANSKRIPT-15: hat A eine Zeile durch denselben Text mit anderer Rolle ersetzt, bringt das naechste Schreiben von B die alte Rolle nicht zurueck", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await a.addTranscript(call.id, "agent", "Eins");
  await b.attachActiveCall(call.id);
  await a.purgeTranscript(call.id);
  await a.addTranscript(call.id, "caller", "Eins");
  await b.recordCostProfile(call.id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  assert.deepEqual(await zeilenInDatenbank(db, KUNDE, call.id), [{ role: "caller", text: "Eins" }]);
});
