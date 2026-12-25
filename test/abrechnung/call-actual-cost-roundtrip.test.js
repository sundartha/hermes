import test, { before } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";

let makePgStore, BOOTSTRAP;
before(async () => {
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
  return { store, runner, db };
}


const newCall = (over = {}) => ({
  direction: "outbound",
  from: "+49",
  to: "+49",
  tenantId: BOOTSTRAP,
  ...over,
});

test("A1 (pg): actualCostMicroCents=51300 ueberlebt Flush+Reopen als NUMBER (kein BIGINT-String)", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  created.actualCostMicroCents = 51300;
  await store.persistCall(created.id);
  const reopened = makePgStore(runner);
  await reopened.init();
  const hydrated = await reopened.leseCall(created.id);
  assert.equal(hydrated.actualCostMicroCents, 51300);
  assert.equal(typeof hydrated.actualCostMicroCents, "number", "BIGINT darf nicht als String hydrieren");
});

test("A2 (pg): actualCostMicroCents=51300 steht als Ganzzahl in der Spalte der Datenbank", async () => {
  const { store, db } = await makePgTestStore();
  const created = store.createCall(newCall());
  created.actualCostMicroCents = 51300;
  await store.persistCall(created.id);
  const { rows } = await db.query("SELECT actual_cost_micro_cents::text AS wert FROM call WHERE id = $1", [created.id]);
  assert.equal(rows[0].wert, "51300");
});

test("B1 (pg): Call ohne Kosten-Felder -> null/0 nach Flush+Reopen, kein NaN", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.persistCall(created.id);
  const reopened = makePgStore(runner);
  await reopened.init();
  const hydrated = await reopened.leseCall(created.id);
  assert.equal(hydrated.actualCostMicroCents, null);
  assert.equal(hydrated.costTruedAt, null);
  assert.equal(hydrated.costTruedSource, null);
  assert.equal(hydrated.costTruingAttempts, 0);
  assert.ok(!Number.isNaN(hydrated.actualCostMicroCents));
});

test("B2 (pg Alt-Shape): ein Call, dessen Kosten-Felder in der Datenbank leer sind, hydriert zu null/0", async () => {
  const { store, runner, db } = await makePgTestStore();
  const created = store.createCall(newCall());
  const startedAt = "2026-01-01T00:00:00.000Z";
  created.startedAt = startedAt;
  created.actualCostMicroCents = 51300;
  created.costTruedAt = "2026-07-20T10:00:00.000Z";
  created.costTruedSource = "incomplete";
  created.costTruingAttempts = 3;
  await store.persistCall(created.id);
  await db.query(
    `UPDATE call SET estimated_cost_cents = NULL, actual_cost_micro_cents = NULL, cost_trued_at = NULL,
       cost_trued_source = NULL, cost_truing_attempts = 0 WHERE id = $1`,
    [created.id],
  );
  const reopened = makePgStore(runner);
  await reopened.init();
  const hydrated = await reopened.leseCall(created.id);
  assert.ok(hydrated, "Alt-Call muss geladen werden");
  assert.equal(hydrated.startedAt, startedAt);
  assert.equal(hydrated.actualCostMicroCents, null);
  assert.equal(hydrated.costTruedAt, null);
  assert.equal(hydrated.costTruedSource, null);
  assert.equal(hydrated.costTruingAttempts, 0);
  assert.ok(!Number.isNaN(hydrated.costTruingAttempts + 1), "P3 rechnet +1 - darf nie NaN werden");
});

test("D1 (pg): migrate() zweimal auf derselben DB -> kein Throw, geschriebene Zeile bleibt unveraendert", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  created.actualCostMicroCents = 777;
  await store.persistCall(created.id);

  await assert.doesNotReject(async () => {
    const second = makePgStore(runner);
    await second.init();
  });

  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal((await reopened.leseCall(created.id)).actualCostMicroCents, 777, "Zeile bleibt nach doppeltem migrate() unveraendert");
});
