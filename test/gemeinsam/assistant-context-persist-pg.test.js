import test, { before } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";

const CTX = {
  summary: "Stammkunde will Freitag vormittag",
  recipient_relationship: "Stammfriseur",
  desired_outcome: "Termin Freitag vormittag",
  key_facts: ["Name Mueller", "bevorzugt vormittags"],
};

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

test("PG1: context round-trippt ueber Re-Hydrierung (JSONB-Spalte + rowToCall)", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall({ context: CTX }));
  await store.persistCall(created.id);
  assert.deepEqual((await store.leseCall(created.id)).context, CTX, "nach dem Anlegen in der Zeile sichtbar");
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.deepEqual(
    (await reopened.leseCall(created.id)).context,
    CTX,
    "context ueberlebt den Reopen (Spalte beim Schreiben und Lesen gemappt)",
  );
});

test("PG2: ohne context -> null, round-trippt als null", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  assert.equal(created.context, null, "createCall ohne context -> null");
  await store.persistCall(created.id);
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal((await reopened.leseCall(created.id)).context, null, "NULL -> null (json-Parity)");
});
