import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { aufgabenAmAnruf } from "../gemeinsam/aufgaben-am-anruf.js";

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
  const db = await pgliteAlsRolleOhneSuperuser();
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

test("V3-F1: eine zweite Instanz sieht die belegte Nummer eines Anrufs, den nur die Datenbank kennt", async () => {
  const { b } = await aufbau();
  assert.equal(await b.numberHasActiveCall(ABSENDER), true);
  assert.equal(await b.numberHasActiveCall("+4930555000399"), false);
});

test("V3-F2: eine zweite Instanz findet Konversation und Anrufe des Mandanten in der Datenbank", async () => {
  const { b, callId } = await aufbau();
  assert.equal(await b.anderesAnrufMitKonversation("call_anderer", KONVERSATION), true);
  assert.equal(await b.anderesAnrufMitKonversation(callId, KONVERSATION), false);
  assert.deepEqual((await b.anrufeDesMandanten(KUNDE)).map((call) => call.id), [callId]);
});

test("V3-F3: eine zweite Instanz zaehlt und listet aktive Anrufe sowie Anrufe seit einem Zeitpunkt aus der Datenbank", async () => {
  const { b, callId } = await aufbau();
  assert.deepEqual((await b.activeCallsForSql(KUNDE)).map((call) => call.id), [callId]);
  assert.ok((await b.aktiveAnrufeAlle()).some((call) => call.id === callId));
  assert.equal(await b.zaehleAnrufeSeit(KUNDE, "2000-01-01T00:00:00.000Z"), 1);
});

test("V3-F4: eine zweite Instanz liest Posteingang-Anrufe und Aktionspunkte aus der Datenbank", async () => {
  const { b, callId, db } = await aufbau();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query("UPDATE call SET inbox_entry_at = now() WHERE id = $1", [callId]);
  const posteingang = await b.takeInboxEntries(KUNDE, { limit: 10, includeSeen: true });
  assert.ok(posteingang.entries.some((eintrag) => eintrag.call_id === callId));
  await b.addActionItem(callId, "Rückruf klären");
  const c = await neueInstanz(db);
  assert.deepEqual((await aufgabenAmAnruf(c, callId, KUNDE)).map((punkt) => punkt.text), ["Rückruf klären"]);
});

const EXPORT_FEHLER_LOG = "[pg] anruf-export lesen fehlgeschlagen:";

function logzeilenMitAnfang(fehlerausgabe, anfang) {
  const aufrufe = fehlerausgabe.mock.calls;
  return aufrufe.map((aufruf) => aufruf.arguments).filter((argumente) => argumente[0] === anfang);
}

async function instanzMitLesefehler(db) {
  const zustand = { kaputt: false };
  const store = makePgStore({
    withClient: (arbeit) =>
      arbeit({
        query: async (text, params) => {
          if (zustand.kaputt && /FROM call WHERE tenant_id = \$1/.test(text)) throw new Error("Export weg");
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  });
  await store.init();
  return { store, zustand };
}

test("V3-F5: scheitert das Lesen fuer den Anruf-Export, steht die Fehlermeldung im Log und der Fehler kommt beim Aufrufer an", async (t) => {
  const { db } = await aufbau();
  const { store, zustand } = await instanzMitLesefehler(db);
  const fehlerausgabe = t.mock.method(console, "error", () => {});

  zustand.kaputt = true;
  await assert.rejects(store.zaehleAnrufeSeit(KUNDE, "2000-01-01T00:00:00.000Z"), /^Error: Export weg$/);
  await assert.rejects(store.exportTenantDataGelesen(KUNDE), /^Error: Export weg$/);
  await assert.rejects(store.exportTenantDataGelesen(KUNDE, { anrufe: 1 }), /^Error: Export weg$/);

  assert.deepEqual(
    logzeilenMitAnfang(fehlerausgabe, EXPORT_FEHLER_LOG),
    [
      [EXPORT_FEHLER_LOG, "Export weg"],
      [EXPORT_FEHLER_LOG, "Export weg"],
      [EXPORT_FEHLER_LOG, "Export weg"],
    ],
  );
});

test("V3-F6: der Anruf-Export einer zweiten Instanz liefert die neuesten Anrufe des Mandanten aus der Datenbank", async () => {
  const { b, callId } = await aufbau();
  assert.deepEqual((await b.exportTenantDataGelesen(KUNDE, { anrufe: 1 })).calls.map((call) => call.id), [callId]);
  assert.deepEqual((await b.exportTenantDataGelesen(KUNDE)).calls.map((call) => call.id), [callId]);
});
