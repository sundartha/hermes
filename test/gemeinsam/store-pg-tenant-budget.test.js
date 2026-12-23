import { test } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import * as ops from "../../src/store/state-ops.js";
import { PRICES, tokensOf } from "../_prices.js";

const TENANT_A = "tenant_a";
const TENANT_B = "tenant_b";
const APP_ROLE = "app_user";

test("P4 Test 2: trackUsage(A) beeinflusst B nicht (frischer Null-Bucket)", async () => {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, TENANT_A);
  await legeMandantAn(store, TENANT_B);
  await store.trackUsage(TENANT_A, tokensOf(1_000_000, 1_000_000), PRICES);
  assert.equal((await store.usageOf(TENANT_A)).inputTokens, 1_000_000, "A ist gebucht");
  const bucketB = await store.usageOf(TENANT_B);
  assert.deepEqual(bucketB, {
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    costMicroCentsRem: 0,
    costCorrectionMicroCentsRem: 0,
    ttsCharacters: 0,
    calls: 0,
    spendMonthKey: null,
    spendMonthCostCents: 0,
    budgetPeriodBaselineCents: 0,
  });
});

test("P4 Test 4: countOutboundCallsSince pro-Tenant + pro-Nutzer + global", async () => {
  const { store } = await makePgTestStore();
  const s = store.load();
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  ops.createCall(s, {
    direction: "outbound",
    from: "+49",
    to: "+49",
    tenantId: TENANT_A,
    requestedBy: "x@a",
  });
  ops.createCall(s, {
    direction: "outbound",
    from: "+49",
    to: "+49",
    tenantId: TENANT_A,
    requestedBy: "y@a",
  });
  ops.createCall(s, {
    direction: "outbound",
    from: "+49",
    to: "+49",
    tenantId: TENANT_B,
    requestedBy: "x@a",
  });
  ops.createCall(s, { direction: "inbound", from: "+49", to: "+49", tenantId: TENANT_A });
  assert.equal(ops.countOutboundCallsSince(s, since, { tenantId: TENANT_A }), 2, "A-Outbound");
  assert.equal(ops.countOutboundCallsSince(s, since, { tenantId: TENANT_B }), 1, "B-Outbound");
  assert.equal(
    ops.countOutboundCallsSince(s, since, { requestedBy: "x@a" }),
    2,
    "Nutzer x@a ueber Tenants",
  );
  assert.equal(
    ops.countOutboundCallsSince(s, since, { tenantId: TENANT_A, requestedBy: "x@a" }),
    1,
  );
  assert.equal(ops.countOutboundCallsSince(s, since), 3, "alle Outbound (globale Bremse)");
});

test("outbound-p1d: countOutboundCallsSince mit to-Filter -> per-(Tenant,Ziel) isoliert", async () => {
  const { store } = await makePgTestStore();
  const s = store.load();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const VICTIM = "+4915112345678";
  const OTHER = "+4915199999999";
  for (let i = 0; i < 3; i++)
    ops.createCall(s, {
      direction: "outbound",
      from: "+49",
      to: VICTIM,
      tenantId: TENANT_A,
      requestedBy: "x@a",
    });
  ops.createCall(s, {
    direction: "outbound",
    from: "+49",
    to: OTHER,
    tenantId: TENANT_A,
    requestedBy: "x@a",
  });
  ops.createCall(s, {
    direction: "outbound",
    from: "+49",
    to: VICTIM,
    tenantId: TENANT_B,
    requestedBy: "z@b",
  });

  assert.equal(
    ops.countOutboundCallsSince(s, since, { tenantId: TENANT_A, to: VICTIM }),
    3,
    "A -> Opfer",
  );
  assert.equal(
    ops.countOutboundCallsSince(s, since, { tenantId: TENANT_A, to: OTHER }),
    1,
    "A -> anderes Ziel unberuehrt",
  );
  assert.equal(
    ops.countOutboundCallsSince(s, since, { tenantId: TENANT_B, to: VICTIM }),
    1,
    "B -> Opfer (A erschoepft B NICHT)",
  );
  assert.equal(
    ops.countOutboundCallsSince(s, since, { to: VICTIM }),
    4,
    "to ohne tenantId = alle ans Opfer",
  );
});

async function setupUsageRls() {
  const db = await neuePglite();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();

  for (const tenantId of [TENANT_A, TENANT_B]) {
    await db.query(`INSERT INTO tenant (id) VALUES ($1) ON CONFLICT DO NOTHING`, [tenantId]);
    await db.query(
      `INSERT INTO usage (tenant_id, input_tokens, output_tokens, cost_eur, calls)
       VALUES ($1, 100, 200, 3.5, 4)`,
      [tenantId],
    );
  }

  await db.exec(
    `CREATE ROLE ${APP_ROLE} NOLOGIN;
     GRANT SELECT, INSERT, UPDATE, DELETE ON usage TO ${APP_ROLE};
     GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};`,
  );
  return db;
}

test("P4 Test 5: usage-Tabelle ist tenant-isoliert (Cross-Tenant-Read = leer, RLS)", async () => {
  const db = await setupUsageRls();
  await db.query(`SET ROLE ${APP_ROLE}`);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
  try {
    const tenantIds = (await db.query(`SELECT tenant_id FROM usage ORDER BY tenant_id`)).rows.map(
      (r) => r.tenant_id,
    );
    assert.deepEqual(tenantIds, [BOOTSTRAP_TENANT_ID], "nur die Owner-usage-Zeile sichtbar");
    assert.ok(!tenantIds.includes(TENANT_A), "fremde usage-Zeile A unsichtbar");
    assert.ok(!tenantIds.includes(TENANT_B), "fremde usage-Zeile B unsichtbar");
  } finally {
    await db.query(`RESET ROLE`);
  }
});

async function setupMeterRls() {
  const db = await neuePglite();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();

  for (const tenantId of [TENANT_A, TENANT_B]) {
    await db.query(`INSERT INTO tenant (id) VALUES ($1) ON CONFLICT DO NOTHING`, [tenantId]);
    await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
    await db.query(
      `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, 400, 500)`,
      [tenantId],
    );
    await db.query(
      `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
       VALUES ($1, $2, NULL, 'number_month', 1, 500, '2026-01-01T00:00:00.000Z')`,
      [`ue_${tenantId}`, tenantId],
    );
  }
  await db.query(`RESET app.current_tenant`);

  await db.exec(
    `CREATE ROLE ${APP_ROLE} NOLOGIN;
     GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_budget TO ${APP_ROLE};
     GRANT SELECT, INSERT, UPDATE, DELETE ON usage_event TO ${APP_ROLE};
     GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};`,
  );
  return db;
}

test("P6b3 Test 6: tenant_budget ist tenant-isoliert (Cross-Tenant-Read = leer, RLS)", async () => {
  const db = await setupMeterRls();
  await db.query(`SET ROLE ${APP_ROLE}`);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT_A]);
  try {
    const tenantIds = (
      await db.query(`SELECT tenant_id FROM tenant_budget ORDER BY tenant_id`)
    ).rows.map((r) => r.tenant_id);
    assert.deepEqual(tenantIds, [TENANT_A], "nur die eigene tenant_budget-Zeile sichtbar");
    assert.ok(!tenantIds.includes(TENANT_B), "fremde tenant_budget-Zeile B unsichtbar");
    assert.ok(!tenantIds.includes(BOOTSTRAP_TENANT_ID), "Owner-Zeile (falls vorhanden) unsichtbar");
  } finally {
    await db.query(`RESET ROLE`);
  }
});

test("P6b3 Test 7: usage_event ist tenant-isoliert (Cross-Tenant-Read = leer, RLS)", async () => {
  const db = await setupMeterRls();
  await db.query(`SET ROLE ${APP_ROLE}`);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT_A]);
  try {
    const tenantIds = (
      await db.query(`SELECT tenant_id FROM usage_event ORDER BY tenant_id`)
    ).rows.map((r) => r.tenant_id);
    assert.deepEqual(tenantIds, [TENANT_A], "nur die eigenen usage_event-Zeilen sichtbar");
    assert.ok(!tenantIds.includes(TENANT_B), "fremde usage_event-Zeile B unsichtbar");
  } finally {
    await db.query(`RESET ROLE`);
  }
});

test("outbound-p1c Test 9 (pg): gebuchte costCents ueberleben einen Neustart", async () => {
  const { store, runner } = await makePgTestStore();
  const s = store.load();
  ops.registerTenant(s, "user_x", { firstName: "Max" });
  await store.save();
  await store.addResearchFeeCostCents("user_x", 250);

  const store2 = makePgStore(runner);
  await store2.init();
  assert.equal((await store2.usageOf("user_x")).costCents, 250, "gebuchte costCents stehen in der Datenbank");
});
