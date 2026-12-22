import test from "node:test";
import assert from "node:assert/strict";
import { speicherBereiche } from "../../src/store.js";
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

test("Mandant anlegen: die Nummernsuche liefert nichts, wenn die Datenbank den Mandanten der Nummer nicht liefert, und sonst die Nummer mit geladenem Mandanten, ohne sie in die Kopie zu legen", async () => {
  const { db, runner } = await makePgTestStore();
  let mandantVerborgen = true;
  const client = {
    query: async (text, params) => {
      if (mandantVerborgen && /^\s*SELECT status FROM tenant WHERE id = \$1/.test(text)) return { rows: [] };
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  const store = makePgStore({ withClient: (fn) => fn(client) });
  await store.init();
  const id = "t_anlegen_nachladen_1";
  const e164 = "+4915198765432";
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  await db.query("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_anlegen_1', $1, $2, 'telnyx', 'active')", [id, e164]);

  const { anrufe } = speicherBereiche(store);
  assert.equal(await anrufe.numberRecordByE164(e164), null);
  assert.equal(store.load().numbers.some((n) => n.id === "num_anlegen_1"), false);
  assert.equal(store.load().tenants.some((t) => t.id === id), false);

  mandantVerborgen = false;
  const gefunden = await anrufe.numberRecordByE164(e164);
  assert.deepEqual([gefunden?.id, gefunden?.tenantId], ["num_anlegen_1", id]);
  assert.equal(store.load().numbers.some((n) => n.id === "num_anlegen_1"), false);
  assert.equal(store.load().tenants.some((t) => t.id === id), true);
});

test("Mandant anlegen: nach dem Speichern gelten nur die gespeicherten Mandanten als bekannt, ein neuer Mandant wird beim nächsten Speichern geschrieben", async () => {
  const { db, runner } = await makePgTestStore();
  const client = {
    query: (text, params) => runner.withClient((echt) => echt.query(text, params)),
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  const store = makePgStore({ withClient: (fn) => fn(client) });
  await store.init();
  await store.save();
  const id = "Stryker was here";
  store.load().tenants.push({ id, status: "active" });

  await store.save();

  const zeilen = await db.query("SELECT id FROM tenant WHERE id = $1", [id]);
  assert.equal(zeilen.rows.length, 1);
});

test("Mandant anlegen: ein per ensureTenant geladener Mandant, der danach aus der Datenbank verschwindet, wird beim Speichern nicht wieder angelegt", async () => {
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
  const id = "t_anlegen_geladen_1";
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  await store.ensureTenant(id);
  assert.equal(store.load().tenants.some((t) => t.id === id), true);
  await db.query("DELETE FROM tenant WHERE id = $1", [id]);

  await store.save();

  assert.deepEqual(geschrieben, []);
  const zeilen = await db.query("SELECT id FROM tenant WHERE id = $1", [id]);
  assert.equal(zeilen.rows.length, 0);
});
