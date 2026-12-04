import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_h3e_kunde";
const ABSENDER = "+4930555006793";
const ABSENDER_NIE = "+4930555006794";
const ZIEL = "+4915112346793";
const GESCHRIEBEN = "geschrieben";
const NIE_GESCHRIEBEN = "nie geschrieben";
const POSTEINGANG_FEHLER = "[pg] Posteingang speichern fehlgeschlagen:";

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
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  await neueInstanz(runner);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(runner);
  await a.save();
  const protokoll = () => fehler.mock.calls.map((aufruf) => aufruf.arguments[0]);
  return { db, runner, a, protokoll };
}

const anlegen = (store, { goal, from }) =>
  store.createCall({ direction: "outbound", from, to: ZIEL, goal, tenantId: KUNDE, provider: "telnyx" });

async function geschriebenerAnruf(store) {
  const call = anlegen(store, { goal: GESCHRIEBEN, from: ABSENDER });
  await store.persistCall(call.id);
  await store.drainFlushes();
  return call;
}

async function mitNieGeschriebenemAnruf(t) {
  const welt = await aufbau(t);
  await welt.db.exec(SPERRE_SQL);
  const nie = anlegen(welt.a, { goal: NIE_GESCHRIEBEN, from: ABSENDER_NIE });
  await welt.a.save();
  return { ...welt, nie };
}

async function zeilen(db, sql) {
  await setzeKontext(db, KUNDE);
  return (await db.query(sql)).rows;
}

test("6759 H3e K3: zu einem nie geschriebenen Anruf entsteht keine Benachrichtigung, auch nicht beim spaeteren Speichern", async (t) => {
  const { db, a, nie } = await mitNieGeschriebenemAnruf(t);
  await a.addNotification("Anruf beendet", "Text", nie.id);
  assert.deepEqual(a.load().notifications, []);
  await db.exec(SPERRE_WEG_SQL);
  await a.save();
  await a.drainFlushes();
  assert.deepEqual(await zeilen(db, "SELECT id FROM notification"), []);
});

test("6759 H3e K3: eine Benachrichtigung zu einem geschriebenen Anruf steht einmal in der Datenbank und in der Kopie", async (t) => {
  const { db, a } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  await a.addNotification("Anruf beendet", "Text", call.id);
  assert.deepEqual(await zeilen(db, "SELECT title, call_id FROM notification"), [{ title: "Anruf beendet", call_id: call.id }]);
  assert.deepEqual(a.load().notifications.map((meldung) => meldung.callId), [call.id]);
});

test("6759 H3e K3: eine Benachrichtigung, die nur in der Kopie steht, wird nicht nachgeschrieben", async (t) => {
  const { db, a } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  a.load().notifications.unshift({ id: "n_nur_kopie", callId: call.id, title: "Nur Kopie", body: "x", at: "2000-01-01T00:00:00.000Z" });
  await a.save();
  await a.drainFlushes();
  assert.deepEqual(await zeilen(db, "SELECT id FROM notification"), []);
});

test("6759 H3e: eine Benachrichtigung ohne Anruf wird nachgeschrieben und kehrt nach dem Loeschen nicht zurueck", async (t) => {
  const { db, a, protokoll } = await aufbau(t);
  const meldungen = "SELECT title, call_id, tenant_id FROM notification";
  a.addNotification("Hinweis", "ohne Anruf");
  await a.drainFlushes();
  await setzeKontext(db, BOOTSTRAP_TENANT_ID);
  assert.deepEqual((await db.query(meldungen)).rows, [{ title: "Hinweis", call_id: null, tenant_id: BOOTSTRAP_TENANT_ID }]);
  await db.query("DELETE FROM notification");
  await a.save();
  await a.drainFlushes();
  await setzeKontext(db, BOOTSTRAP_TENANT_ID);
  assert.deepEqual((await db.query(meldungen)).rows, []);
  assert.ok(!protokoll().includes(POSTEINGANG_FEHLER));
});

test("6759 H3e: eine abgelehnte Benachrichtigung ohne Anruf steht im Log und wird beim naechsten Speichern nachgeschrieben", async (t) => {
  const { db, a, protokoll } = await aufbau(t);
  await db.exec("ALTER TABLE notification RENAME COLUMN body TO body_weg");
  a.addNotification("Hinweis", "ohne Anruf");
  await assert.rejects(a.drainFlushes(), /body/);
  assert.ok(protokoll().includes(POSTEINGANG_FEHLER));
  await db.exec("ALTER TABLE notification RENAME COLUMN body_weg TO body");
  await a.save();
  await a.drainFlushes();
  await setzeKontext(db, BOOTSTRAP_TENANT_ID);
  assert.deepEqual((await db.query("SELECT title FROM notification")).rows, [{ title: "Hinweis" }]);
});

test("6759 H3e: der Posteingang liefert einen markierten Anruf aus der Datenbank", async (t) => {
  const { a } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  await a.markInboxEntry(call.id, true);
  const seite = await a.takeInboxEntries(KUNDE, { limit: 10, includeSeen: true });
  assert.deepEqual(seite.entries.map((eintrag) => eintrag.call_id), [call.id]);
  assert.equal(seite.remaining, 0);
});
