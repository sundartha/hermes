import test, { before } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";

let makePgStore, views, BOOTSTRAP;
before(async () => {
  ({ makePgStore } = await import("../../src/store/pg.js"));
  views = await import("../../src/store/views.ts");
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

test("AL-P1-1: callerTurns round-trippt ueber Re-Hydrierung (Spalte + flush + rowToCall)", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.countCallerTurn(created.id);
  await store.countCallerTurn(created.id);
  await store.countCallerTurn(created.id);
  assert.equal((await store.leseCall(created.id)).callerTurns, 3, "nach dem Schreiben in der Zeile sichtbar");
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal(
    (await reopened.leseCall(created.id)).callerTurns,
    3,
    "callerTurns ueberlebt den Reopen (Spalte + ON CONFLICT DO UPDATE SET + rowToCall)",
  );
});

test("AL-P1-2: telnyxConversationId round-trippt (Altbestand-Spalte)", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.persistCall(created.id);
  await runner.withClient((client) =>
    client.query("UPDATE call SET telnyx_conversation_id = $1 WHERE id = $2", ["conv-first", created.id]),
  );
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal(
    (await reopened.leseCall(created.id)).telnyxConversationId,
    "conv-first",
    "telnyxConversationId ueberlebt den Reopen",
  );
});

test("AL-P1-5: publicCall strippt telnyxConversationId und callerTurns", () => {
  const stripped = views.publicCall({
    id: "call_x",
    telnyxConversationId: "conv-should-not-leak",
    callerTurns: 5,
    status: "active",
  });
  assert.equal(stripped.telnyxConversationId, undefined, "telnyxConversationId darf die API nicht verlassen");
  assert.equal(stripped.callerTurns, undefined, "callerTurns darf die API nicht verlassen");
  assert.equal(stripped.status, "active", "unbeteiligte Felder bleiben erhalten");
});
