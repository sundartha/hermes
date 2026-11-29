import test from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

test("Mandant anlegen: ein Mandant, den die Datenbank erst nach dem Start dieser Instanz bekam, wird beim Speichern nicht noch einmal geschrieben", async () => {
  const { db, runner } = await makePgTestStore();
  const geschrieben = [];
  const client = {
    query: async (text, params) => {
      if (/^\s*INSERT INTO tenant\b/.test(text) && params[0] !== BOOTSTRAP_TENANT_ID) geschrieben.push(params[0]);
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  const store = makePgStore({ withClient: (fn) => fn(client) });
  await store.init();
  const id = "t_anlegen_vorhanden_1";
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  store.load().tenants.push({ id, status: "active" });

  await store.save();

  assert.deepEqual(geschrieben, []);
});
