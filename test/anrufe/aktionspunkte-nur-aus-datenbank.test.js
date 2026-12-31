import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { aufgabenAmAnruf } from "../gemeinsam/aufgaben-am-anruf.js";

const KUNDE = "t_6759_h3d_kunde";
const ABSENDER = "+4930555006783";
const ZIEL = "+4915112346783";
const GESCHRIEBEN = "geschrieben";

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
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  await neueInstanz(runner);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(runner);
  return { db, runner, a };
}

const anlegen = (store, { goal, from }) =>
  store.createCall({ direction: "outbound", from, to: ZIEL, goal, tenantId: KUNDE, provider: "telnyx" });

async function geschriebenerAnruf(store) {
  const call = anlegen(store, { goal: GESCHRIEBEN, from: ABSENDER });
  await store.persistCall(call.id);
  return call;
}

test("6759 H3d K1: ist der Anruf geloescht, steht seine Aufgabe nicht mehr in der Liste, auch nicht nach dem Abhaken auf Instanz B", async (t) => {
  const { db, runner, a } = await aufbau(t);
  const call = await geschriebenerAnruf(a);
  const { item } = await a.addActionItem(call.id, "Rueckruf klaeren");
  const b = await neueInstanz(runner);
  await setzeKontext(db, KUNDE);
  await db.query("DELETE FROM call WHERE id = $1", [call.id]);
  assert.deepEqual(await aufgabenAmAnruf(b, call.id, KUNDE), []);
  await b.toggleActionItem(KUNDE, item.id);
  assert.deepEqual(await aufgabenAmAnruf(b, call.id, KUNDE), []);
});
