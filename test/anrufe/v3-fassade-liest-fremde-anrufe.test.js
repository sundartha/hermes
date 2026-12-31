import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";

const KUNDE = "t_v3_fassade";
const ABSENDER = "+4930555000388";
const ZIEL = "+4915112349988";
const KONVERSATION = "conv_v3_fassade";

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
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`UPDATE call SET elevenlabs_conversation_id = $1 WHERE id = $2`, [KONVERSATION, call.id]);
  return { b: await neueInstanz(db), callId: call.id, db };
}

test("V3-F2: eine zweite Instanz findet die Konversation eines Anrufs in der Datenbank", async () => {
  const { b, callId } = await aufbau();
  assert.equal(await b.anderesAnrufMitKonversation("call_anderer", KONVERSATION), true);
  assert.equal(await b.anderesAnrufMitKonversation(callId, KONVERSATION), false, "die eigene Konversation gilt fuer denselben Anruf nicht als belegt");
  assert.equal(await b.anderesAnrufMitKonversation("call_anderer", "conv_an_keinem_anruf"), false, "eine Konversation, die kein Anruf traegt, ist frei");
});

test("V3-F3: eine zweite Instanz listet die aktiven Anrufe eines Kunden und zaehlt seine Anrufe seit einem Zeitpunkt aus der Datenbank", async () => {
  const { b, callId } = await aufbau();
  assert.deepEqual((await b.activeCallsForSql(KUNDE)).map((call) => call.id), [callId]);
  assert.equal(await b.zaehleAnrufeSeit(KUNDE, "2000-01-01T00:00:00.000Z"), 1);
});

test("V3-F5: scheitert das Lesen der Anrufe beim Zaehlen, beim Export oder fuer die Ansicht, kommt der Fehler beim Aufrufer an", async (t) => {
  const { b, db } = await aufbau();
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "call", bei: "lesen" });
  const gestoert = { message: stoerung.meldung };

  await assert.rejects(b.zaehleAnrufeSeit(KUNDE, "2000-01-01T00:00:00.000Z"), gestoert);
  await assert.rejects(b.exportTenantDataGelesen(KUNDE), gestoert);
  await assert.rejects(b.anrufeFuerAnsicht(KUNDE, { hoechstens: 1 }), gestoert);
  await stoerung.beheben();
});
