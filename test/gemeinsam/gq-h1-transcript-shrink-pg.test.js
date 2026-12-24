import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgStore } from "../../src/store/pg.js";
import { makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

async function reopen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

function seedCall(store) {
  return store.createCall({
    direction: "outbound",
    from: "+4915100000000",
    to: "+4915111111111",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
}

async function transcriptAusDb(db, callId) {
  const rows = await db.query(
    `SELECT role, text FROM transcript_segment WHERE call_id=$1 ORDER BY id ASC`,
    [callId],
  );
  return rows.rows.map((r) => `${r.role}:${r.text}`);
}

async function schrumpfeGelesenenAnruf(store, callId) {
  (await store.leseCall(callId)).transcript.pop();
}

test("GQ-H1-PG-1: eine nur am gelesenen Anruf entfernte Zeile bleibt in der DB stehen", async () => {
  const { store, db } = await makePgTestStore();
  const call = seedCall(store);
  await store.addTranscript(call.id, "caller", "Was wuerde ich das wissen?");
  await store.addTranscript(call.id, "agent", "nie gesprochen");

  await schrumpfeGelesenenAnruf(store, call.id);

  assert.deepEqual(await transcriptAusDb(db, call.id), ["caller:Was wuerde ich das wissen?", "agent:nie gesprochen"]);
});

test("GQ-H1-PG-2: nach dem Entfernen am gelesenen Anruf landen FOLGENDE Segmente weiterhin in der DB", async () => {
  const { store, db } = await makePgTestStore();
  const call = seedCall(store);
  await store.addTranscript(call.id, "caller", "Was wuerde ich das wissen?");
  await store.addTranscript(call.id, "agent", "nie gesprochen");
  await schrumpfeGelesenenAnruf(store, call.id);

  await store.addTranscript(call.id, "caller", "Was wuerde ich das wissen? Das musst Du wissen.");
  await store.addTranscript(call.id, "agent", "die echte Antwort");

  assert.deepEqual(await transcriptAusDb(db, call.id), [
    "caller:Was wuerde ich das wissen?",
    "agent:nie gesprochen",
    "caller:Was wuerde ich das wissen? Das musst Du wissen.",
    "agent:die echte Antwort",
  ]);
});

test("GQ-H1-PG-3: der Stand der DB ueberlebt den Neustart, nicht der des gelesenen Anrufs", async () => {
  const { store, db } = await makePgTestStore();
  const call = seedCall(store);
  await store.addTranscript(call.id, "caller", "Fragment");
  await store.addTranscript(call.id, "agent", "nie gesprochen");
  await schrumpfeGelesenenAnruf(store, call.id);
  await store.addTranscript(call.id, "agent", "die echte Antwort");

  const frisch = await reopen(db);
  assert.deepEqual(
    (await frisch.leseCall(call.id)).transcript.map((t) => `${t.role}:${t.text}`),
    ["caller:Fragment", "agent:nie gesprochen", "agent:die echte Antwort"],
  );
});

test("GQ-H1-PG-6: die Entfernung am gelesenen Anruf aendert weder diesen noch einen anderen Anruf in der DB", async () => {
  const { store, db } = await makePgTestStore();
  const einer = seedCall(store);
  const anderer = seedCall(store);
  await store.addTranscript(einer.id, "agent", "meine Antwort");
  await store.addTranscript(anderer.id, "agent", "fremde Antwort");

  await schrumpfeGelesenenAnruf(store, einer.id);

  assert.deepEqual(await transcriptAusDb(db, einer.id), ["agent:meine Antwort"]);
  assert.deepEqual(await transcriptAusDb(db, anderer.id), ["agent:fremde Antwort"]);
});
