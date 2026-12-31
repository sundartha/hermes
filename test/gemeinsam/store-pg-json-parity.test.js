import { test, before } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";

let makePgStore, BOOTSTRAP;

before(async () => {
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
});

async function makePgTestStore() {
  const db = await neueTestdatenbank();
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

test("costProfile: eine Altzeile ohne das Feld hydriert auf null", async () => {
  const { store } = await makePgTestStore();
  const pgCreated = store.createCall(newCall());
  assert.equal((await store.leseCall(pgCreated.id)).costProfile, null, "pg: nie gesetzt -> null");
});
