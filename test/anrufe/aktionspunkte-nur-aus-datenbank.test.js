import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_h3d_kunde";
const ABSENDER = "+4930555006783";
const ABSENDER_NIE = "+4930555006784";
const ZIEL = "+4915112346783";
const GESCHRIEBEN = "geschrieben";
const NIE_GESCHRIEBEN = "nie geschrieben";
const VOR_ALLEM = "2000-01-01T00:00:00.000Z";
const UMSCHALT_FEHLER = "[pg] Umschalten des Aktionspunkts fehlgeschlagen:";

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

test("6759 H3d K3: zu einem nie geschriebenen Anruf entsteht kein Aktionspunkt, auch nicht beim spaeteren Speichern", async (t) => {
  const { db, a, nie } = await mitNieGeschriebenemAnruf(t);
  assert.equal(await a.addActionItem(nie.id, "Rueckruf klaeren"), null);
  assert.deepEqual(await a.callActionItems(nie.id), []);
  assert.deepEqual(a.callActionItemsGespiegelt(nie.id), []);
  assert.deepEqual(nie.actionItemIds, []);
  assert.deepEqual(a.load().actionItems, []);
  await db.exec(SPERRE_WEG_SQL);
  await a.save();
  await a.drainFlushes();
  assert.deepEqual(await zeilen(db, "SELECT id FROM action_item"), []);
});

test("6759 H3d K3: ein Aktionspunkt, der nur in der Kopie steht, wird nicht ergaenzt und nicht nachgeschrieben", async (t) => {
  const { db, a } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  a.load().actionItems.unshift({ id: "ai_nur_kopie", callId: call.id, text: "Nur Kopie", type: "todo", done: false, createdAt: VOR_ALLEM });
  await a.save();
  await a.drainFlushes();
  assert.deepEqual(await a.callActionItems(call.id), []);
  assert.deepEqual(await zeilen(db, "SELECT id FROM action_item"), []);
});

test("6759 H3d K3: zu einem geschriebenen Anruf steht der Aktionspunkt einmal in der Datenbank und wird von dort gelesen", async (t) => {
  const { db, a } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  const { item, duplicate } = await a.addActionItem(call.id, "Rueckruf klaeren");
  assert.equal(duplicate, false);
  assert.deepEqual((await a.callActionItems(call.id)).map((punkt) => punkt.text), ["Rueckruf klaeren"]);
  assert.deepEqual(await zeilen(db, "SELECT id, call_id, done FROM action_item"), [{ id: item.id, call_id: call.id, done: false }]);
});

test("6759 H3d K1: Instanz B schaltet einen Aktionspunkt um; ist der Anruf geloescht, bleibt das Umschalten still", async (t) => {
  const { db, runner, a, protokoll } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  const { item } = await a.addActionItem(call.id, "Rueckruf klaeren");
  const b = await neueInstanz(runner);
  await b.ensureTenant(KUNDE);
  b.toggleActionItem(item.id);
  await b.drainFlushes();
  assert.deepEqual(await zeilen(db, "SELECT done FROM action_item"), [{ done: true }]);
  await db.query("DELETE FROM call WHERE id = $1", [call.id]);
  b.toggleActionItem(item.id);
  await b.drainFlushes();
  assert.ok(!protokoll().includes(UMSCHALT_FEHLER));
});
