import test, { before } from "node:test";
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

test("PM2: ohne mandate -> null, round-trippt als null", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  assert.equal(created.mandate, null, "createCall ohne mandate -> null");
  await store.persistCall(created.id);
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal((await reopened.leseCall(created.id)).mandate, null, "NULL -> null (json-Parity)");
});
