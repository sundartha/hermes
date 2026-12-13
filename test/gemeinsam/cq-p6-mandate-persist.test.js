import test, { before } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";

const MANDATE = {
  decide_freely: "Termin an einem Werktag zwischen 9 und 12 Uhr, bis 60 Euro",
  fallback_order: "zuerst Donnerstag, sonst Freitag",
  on_out_of_scope: "take_message",
};

let makePgStore, BOOTSTRAP;
before(async () => {
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
});

async function makePgTestStore() {
  const db = await neuePglite();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, runner };
}

const newCall = (over = {}) => ({
  direction: "outbound",
  from: "+49",
  to: "+49",
  tenantId: BOOTSTRAP,
  ...over,
});

test("PM1: mandate round-trippt ueber Re-Hydrierung (JSONB-Spalte + rowToCall)", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall({ mandate: MANDATE }));
  await store.persistCall(created.id);
  assert.deepEqual((await store.leseCall(created.id)).mandate, MANDATE, "nach dem Anlegen in der Zeile sichtbar");
  await store.save();
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.deepEqual(
    (await reopened.leseCall(created.id)).mandate,
    MANDATE,
    "mandate ueberlebt den Reopen (Spalte + hydrate/flush gemappt)",
  );
});

test("PM2: ohne mandate -> null, round-trippt als null", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  assert.equal(created.mandate, null, "createCall ohne mandate -> null");
  await store.save();
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal((await reopened.leseCall(created.id)).mandate, null, "NULL -> null (json-Parity)");
});
