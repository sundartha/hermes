import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_h3e_kunde";
const ABSENDER = "+4930555006793";
const ABSENDER_NIE = "+4930555006794";
const ZIEL = "+4915112346793";
const GESCHRIEBEN = "geschrieben";
const NIE_GESCHRIEBEN = "nie geschrieben";

const SPERRE_SQL = `CREATE OR REPLACE FUNCTION anruf_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NEW.goal = '${NIE_GESCHRIEBEN}' THEN RAISE EXCEPTION 'anruf gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER anruf_gesperrt BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anruf_gesperrt()`;
const SPERRE_WEG_SQL = "DROP TRIGGER anruf_gesperrt ON call";

const runnerFuer = (db) => ({
  withClient: async (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function aufbau(t) {
  const fehler = t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  await neueInstanz(runner);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(runner);
  return { db, runner, a, fehler };
}

const anlegen = (store, { goal, from }) =>
  store.createCall({ direction: "outbound", from, to: ZIEL, goal, tenantId: KUNDE, provider: "telnyx" });

async function geschriebenerAnruf(store) {
  const call = anlegen(store, { goal: GESCHRIEBEN, from: ABSENDER });
  await store.persistCall(call.id);
  return call;
}

async function mitNieGeschriebenemAnruf(t) {
  const welt = await aufbau(t);
  await welt.db.exec(SPERRE_SQL);
  const nie = anlegen(welt.a, { goal: NIE_GESCHRIEBEN, from: ABSENDER_NIE });
  await assert.rejects(welt.a.persistCall(nie.id), /anruf gesperrt/);
  return { ...welt, nie };
}

async function zeilen(db, sql) {
  await setzeKontext(db, KUNDE);
  return (await db.query(sql)).rows;
}

test("6759 H3e K3: zu einem nie geschriebenen Anruf entsteht keine Benachrichtigung, auch nicht beim naechsten Schreibvorgang", async (t) => {
  const { db, a, nie } = await mitNieGeschriebenemAnruf(t);
  await a.addNotification("Anruf beendet", "Text", nie.id);
  await db.exec(SPERRE_WEG_SQL);
  await a.recordCallControlId(nie.id, "cc_spaeter");
  assert.deepEqual(await zeilen(db, "SELECT id FROM notification"), []);
});

test("6759 H3e K3: eine Benachrichtigung zu einem geschriebenen Anruf steht einmal in der Datenbank", async (t) => {
  const { db, a } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  await a.addNotification("Anruf beendet", "Text", call.id);
  assert.deepEqual(await zeilen(db, "SELECT title, call_id FROM notification"), [{ title: "Anruf beendet", call_id: call.id }]);
});

test("6759 H3e: der Posteingang liefert einen markierten Anruf aus der Datenbank", async (t) => {
  const { a } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  await a.markInboxEntry(call.id, true);
  const seite = await a.takeInboxEntries(KUNDE, { limit: 10, includeSeen: true });
  assert.deepEqual(seite.entries.map((eintrag) => eintrag.call_id), [call.id]);
  assert.equal(seite.remaining, 0);
});
