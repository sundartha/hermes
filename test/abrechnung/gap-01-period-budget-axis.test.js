process.env.MAX_BUDGET_EUR = "30";
process.env.VOICE_TARIFF_DEFAULT_CENTS = "6";

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";

import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

let makePgStore, config, aboUeberAbgleich, ops;

before(async () => {
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ config } = await import("../../src/config.ts"));
  ({ aboUeberAbgleich } = await import("../helpers/abo-ueber-abgleich.js"));
  ops = await import("../../src/store/state-ops.js");
  config.billing.stripeStarterPriceId = "price_starter_test";
  config.billing.stripeBusinessPriceId = "price_business_test";
});

async function makeTestStore() {
  const db = await neuePglite();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store };
}

async function makeExhaustedTenant(tenantId) {
  const { store } = await makeTestStore();
  const s = store.load();
  ops.registerTenant(s, tenantId, { firstName: "Gap01" });
  store.setTenantStripe(tenantId, { customerId: "cus_gap01", paymentMethodId: "pm_gap01" });

  await aboUeberAbgleich({ store, config, tenant: tenantId, planSlug: "starter", aboKennung: "sub_gap01" });
  assert.equal(store.tenantBudgetSnapshot(tenantId, config.billing).capCents, 300, "Vorbedingung: Starter-Decke");

  store.addVoiceUsageCostCents(tenantId, 300);
  assert.equal(store.budgetExceeded(tenantId, config.billing), true, "Vorbedingung: Decke erreicht");
  return store;
}

function periodUpdateAbo({ status = "active" } = {}) {
  return stripeAbo({ id: "sub_gap01", status, beginn: 1893456000, ende: 1896134400 });
}

function applyAbo(store, tenantId, abo) {
  return abgleichMitAbos({ tenant: tenantId, store, abos: [abo], provision: async () => {} });
}

test("nach einem Stripe-Perioden-Wechsel ist die EUR-Gate-Achse zurueckgesetzt (BUDGET_MONTH_ENABLED=false)", async () => {
  assert.equal(config.billing.budgetMonthEnabled, false, "Vorbedingung: der heute laufende Default");

  const tenantId = "t_gap01";
  const store = await makeExhaustedTenant(tenantId);
  await applyAbo(store, tenantId, periodUpdateAbo());
  assert.equal(
    store.tenantSubscription(tenantId).currentPeriodEnd,
    1896134400,
    "Vorbedingung: der Perioden-Anker ist tatsaechlich weitergezogen",
  );

  assert.equal(
    store.budgetExceeded(tenantId, config.billing),
    false,
    "eine neue Abrechnungsperiode setzt die EUR-Gate-Achse zurueck",
  );
});

test("past_due setzt die Achse NICHT zurueck, auch wenn die Kopie die neue Periode von Stripe uebernimmt", async () => {
  const tenantId = "t_gap01_pastdue";
  const store = await makeExhaustedTenant(tenantId);

  await applyAbo(store, tenantId, periodUpdateAbo({ status: "past_due" }));

  assert.equal(store.tenantSubscription(tenantId).zustand, "zahlung_offen", "Vorbedingung: Kopie folgt Stripe");
  assert.equal(store.tenantSubscription(tenantId).currentPeriodEnd, 1896134400, "Kopie traegt die Periode von Stripe");
  assert.equal(store.budgetExceeded(tenantId, config.billing), true, "Achse bleibt gesperrt");
});

test("aktiver billingHold verhindert den Reset trotz status=active", async () => {
  const tenantId = "t_gap01_hold";
  const store = await makeExhaustedTenant(tenantId);
  store.setBillingHold(tenantId, { reason: "payment_failed" });
  assert.ok(store.billingHoldActive(tenantId), "Vorbedingung: Hold ist scharf");

  await applyAbo(store, tenantId, periodUpdateAbo());

  assert.equal(store.budgetExceeded(tenantId, config.billing), true, "kein Freikontingent bei offener Rechnung");
});

test("derselbe Abgleich zweimal oeffnet genau EIN Fenster (Baseline unveraendert)", async () => {
  const tenantId = "t_gap01_retry";
  const store = await makeExhaustedTenant(tenantId);

  await applyAbo(store, tenantId, periodUpdateAbo());
  const baselineAfterFirst = store.usageOf(tenantId).budgetPeriodBaselineCents;
  store.addVoiceUsageCostCents(tenantId, 290);

  await applyAbo(store, tenantId, periodUpdateAbo());

  assert.equal(
    store.usageOf(tenantId).budgetPeriodBaselineCents,
    baselineAfterFirst,
    "ein Retry darf die Baseline nicht nachziehen",
  );
  assert.equal(
    store.budgetExceeded(tenantId, config.billing),
    false,
    "290 von 300 verbraucht - das Fenster laeuft weiter, es beginnt kein zweites",
  );
});
