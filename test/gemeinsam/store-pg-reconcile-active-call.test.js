import test from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";

async function sharedDb() {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (s) => db.exec(s) }),
  };
  return { db, runner };
}

const outboundCall = () => ({
  direction: "outbound",
  from: "+49",
  to: "+49",
  tenantId: BOOTSTRAP_TENANT_ID,
});

async function withTenantContext(db, tenantId, fn) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  return fn();
}

async function seedForeignActiveCall(runner, { withTranscript = false } = {}) {
  const store1 = makePgStore(runner);
  await store1.init();
  const foreign = store1.createCall(outboundCall());
  await store1.markAnswered(foreign.id);
  if (withTranscript) {
    await store1.addTranscript(foreign.id, "caller", "Hallo");
  }
  return foreign;
}

async function statusInDb(db, callId) {
  return withTenantContext(db, BOOTSTRAP_TENANT_ID, async () =>
    (await db.query(`SELECT id, status FROM call WHERE id=$1`, [callId])).rows,
  );
}

async function transcriptSegmentsInDb(db, callId) {
  return withTenantContext(db, BOOTSTRAP_TENANT_ID, async () =>
    (await db.query(`SELECT id FROM transcript_segment WHERE call_id=$1`, [callId])).rows,
  );
}

test("F8: der aktive Anruf einer anderen Instanz bleibt stehen, wenn diese Instanz einen eigenen Anruf anlegt", async () => {
  const { db, runner } = await sharedDb();
  const store2 = makePgStore(runner);
  await store2.init();
  const foreign = await seedForeignActiveCall(runner);

  await store2.persistCall(store2.createCall(outboundCall()).id);

  const rows = await statusInDb(db, foreign.id);
  assert.equal(rows.length, 1, "fremde aktive Zeile steht noch in der Datenbank");
  assert.equal(rows[0].status, "active");
});

test("Schreibt eine andere Instanz, bleiben der laufende Anruf und sein Transkript in der Datenbank", async () => {
  const { db, runner } = await sharedDb();
  const foreign = await seedForeignActiveCall(runner, { withTranscript: true });

  const store2 = makePgStore(runner);
  await store2.init();
  await store2.persistCall(store2.createCall(outboundCall()).id);

  assert.deepEqual(await statusInDb(db, foreign.id), [{ id: foreign.id, status: "active" }]);
  assert.equal((await transcriptSegmentsInDb(db, foreign.id)).length, 1, "das Transkript steht noch in der Datenbank");
});

test("Uebernimmt eine andere Instanz den laufenden Anruf, traegt er seinen Kunden und sein Transkript", async () => {
  const { runner } = await sharedDb();
  const foreign = await seedForeignActiveCall(runner, { withTranscript: true });

  const store2 = makePgStore(runner);
  await store2.init();
  const { tenantId, transcript } = await store2.attachActiveCall(foreign.id);

  assert.equal(tenantId, BOOTSTRAP_TENANT_ID);
  assert.deepEqual(transcript.map(({ role, text }) => ({ role, text })), [{ role: "caller", text: "Hallo" }]);
});
