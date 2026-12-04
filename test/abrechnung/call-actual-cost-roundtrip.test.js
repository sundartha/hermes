import test, { before } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";
import { makeConfigOverrides } from "../helpers.js";

let makePgStore,
  BOOTSTRAP,
  makeMetering,
  config;
before(async () => {
  ({ config } = await import("../../src/config.ts"));
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
  ({ makeMetering } = await import("../../src/billing/metering.ts"));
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
  await store.save();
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
  await store.save();
  const { rows } = await db.query("SELECT actual_cost_micro_cents::text AS wert FROM call WHERE id = $1", [created.id]);
  assert.equal(rows[0].wert, "51300");
});

test("B1 (pg): Call ohne Kosten-Felder -> null/0 nach Flush+Reopen, kein NaN", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.save();
  const reopened = makePgStore(runner);
  await reopened.init();
  const hydrated = await reopened.leseCall(created.id);
  assert.equal(hydrated.estimatedCostCents, null);
  assert.equal(hydrated.actualCostMicroCents, null);
  assert.equal(hydrated.costTruedAt, null);
  assert.equal(hydrated.costTruedSource, null);
  assert.equal(hydrated.costTruingAttempts, 0);
  assert.equal(hydrated.estimatedCostSpendMonthKey, null);
  assert.equal(hydrated.estimatedCostPeriodKey, null);
  assert.ok(!Number.isNaN(hydrated.estimatedCostCents));
  assert.ok(!Number.isNaN(hydrated.actualCostMicroCents));
});

test("B2 (pg Alt-Shape): ein Call, dessen fuenf Kosten-Felder in der Datenbank leer sind, hydriert zu null/0", async () => {
  const { store, runner, db } = await makePgTestStore();
  const created = store.createCall(newCall());
  const startedAt = "2026-01-01T00:00:00.000Z";
  created.startedAt = startedAt;
  created.estimatedCostCents = 18;
  created.actualCostMicroCents = 51300;
  created.costTruedAt = "2026-07-20T10:00:00.000Z";
  created.costTruedSource = "incomplete";
  created.costTruingAttempts = 3;
  await store.save();
  await db.query(
    `UPDATE call SET estimated_cost_cents = NULL, actual_cost_micro_cents = NULL, cost_trued_at = NULL,
       cost_trued_source = NULL, cost_truing_attempts = 0, estimated_cost_spend_month_key = NULL,
       estimated_cost_period_key = NULL WHERE id = $1`,
    [created.id],
  );
  const reopened = makePgStore(runner);
  await reopened.init();
  const hydrated = await reopened.leseCall(created.id);
  assert.ok(hydrated, "Alt-Call muss geladen werden");
  assert.equal(hydrated.startedAt, startedAt);
  assert.equal(hydrated.estimatedCostCents, null);
  assert.equal(hydrated.actualCostMicroCents, null);
  assert.equal(hydrated.costTruedAt, null);
  assert.equal(hydrated.costTruedSource, null);
  assert.equal(hydrated.costTruingAttempts, 0);
  assert.equal(hydrated.estimatedCostSpendMonthKey, null);
  assert.equal(hydrated.estimatedCostPeriodKey, null);
  assert.ok(!Number.isNaN(hydrated.costTruingAttempts + 1), "P3 rechnet +1 - darf nie NaN werden");
});

test("C1 (pg): costTruedSource + costTruingAttempts gesetzt NACH Create ueberleben einen zweiten Flush", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.save();

  const mirrored = store.getCall(created.id);
  mirrored.costTruedSource = "incomplete";
  mirrored.costTruingAttempts = 3;
  assert.equal(store.getCall(created.id).costTruedSource, "incomplete", "Zwischenbeleg vor Flush 2");
  assert.equal(store.getCall(created.id).costTruingAttempts, 3, "Zwischenbeleg vor Flush 2");

  await store.save();
  const reopened = makePgStore(runner);
  await reopened.init();
  const hydrated = await reopened.leseCall(created.id);
  assert.equal(hydrated.costTruedSource, "incomplete", "Mutation nach Create muss den 2. Flush ueberleben");
  assert.equal(hydrated.costTruingAttempts, 3, "Mutation nach Create muss den 2. Flush ueberleben");
});

test("D1 (pg): migrate() zweimal auf derselben DB -> kein Throw, geschriebene Zeile bleibt unveraendert", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  created.actualCostMicroCents = 777;
  await store.save();

  await assert.doesNotReject(async () => {
    const second = makePgStore(runner);
    await second.init();
  });

  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal((await reopened.leseCall(created.id)).actualCostMicroCents, 777, "Zeile bleibt nach doppeltem migrate() unveraendert");
});

test("E1: reconcileVoiceBudget bucht + persistiert denselben Estimate-Wert, stabil gegen spaeteren Tarifwechsel", async () => {
  const { withConfig } = makeConfigOverrides(config);
  const tenantId = BOOTSTRAP;
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(
    newCall({ tenantId, to: "+49123456", direction: "outbound" }),
  );
  const mirrored = store.getCall(created.id);
  mirrored.answeredAt = "2026-07-20T10:00:00.000Z";
  mirrored.endedAt = "2026-07-20T10:03:00.000Z";
  await store.save();
  const ausDerDatenbank = async () => {
    await store.drainFlushes();
    const reopened = makePgStore(runner);
    await reopened.init();
    return reopened.leseCall(created.id);
  };

  await withConfig("voiceTariffDomesticCents", 6, async () => {
    const metering = makeMetering({ store, config });
    const costCentsBeforeFirst = store.usageOf(tenantId).costCents;
    await metering.reconcileVoiceBudget(mirrored);
    const costCentsAfterFirst = store.usageOf(tenantId).costCents;
    assert.equal(costCentsAfterFirst - costCentsBeforeFirst, 18, "3 Minuten * 6 Cent/min = 18 Cent gebucht");
    const persisted = await ausDerDatenbank();
    assert.equal(persisted.estimatedCostCents, 18, "derselbe Betrag wird am Call persistiert");
    const bucket = store.usageOf(tenantId);
    assert.equal(persisted.estimatedCostSpendMonthKey, bucket.spendMonthKey, "Anker = Monatsstempel NACH der Buchung");
    assert.equal(persisted.estimatedCostPeriodKey, bucket.budgetPeriodKey, "Anker = Perioden-Stempel NACH der Buchung");

    const costCentsBeforeSecond = store.usageOf(tenantId).costCents;
    await metering.reconcileVoiceBudget(mirrored);
    assert.equal((await ausDerDatenbank()).estimatedCostCents, 18, "set-once: Estimate bleibt 18");
    assert.equal(
      store.usageOf(tenantId).costCents,
      costCentsBeforeSecond,
      "zweiter Call bucht nicht erneut (die Schätzung des Anrufs steht schon)",
    );
  });

  await withConfig("voiceTariffDomesticCents", 25, async () => {
    const stillPersisted = await ausDerDatenbank();
    assert.equal(stillPersisted.estimatedCostCents, 18, "Estimate bleibt stabil gegen spaeteren Tarifwechsel");
  });
});
