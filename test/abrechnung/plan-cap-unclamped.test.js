process.env.MAX_BUDGET_EUR = "5";
process.env.VOICE_TARIFF_DEFAULT_CENTS = "6";

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

let makePgStore, config, ops, aboUeberAbgleich, bootGuardMod;

before(async () => {
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ config } = await import("../../src/config.ts"));
  ops = await import("../../src/store/state-ops.js");
  ({ aboUeberAbgleich } = await import("../helpers/abo-ueber-abgleich.js"));
  bootGuardMod = await import("../../src/boot-guard.ts");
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
  return { store, runner };
}

async function captureWarn(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => lines.push(a.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.warn = orig;
  }
  return lines;
}

test("(j2a) KS-P9: Abgleich ACTIVATE (business) laeuft durch, Decke bleibt 900 (KEINE Klemm-WARN)", async () => {
  const { store } = await makeTestStore();
  const tenantId = "t_j2a";
  const s = store.load();
  ops.registerTenant(s, tenantId, { firstName: "J2A" });
  store.setTenantStripe(tenantId, { customerId: "cus_j2a" });
  const setStatusCalls = [];
  const provisionCalls = [];
  const warnLines = await captureWarn(() =>
    abgleichMitAbos({
      tenant: tenantId,
      store,
      abos: [stripeAbo({ id: "sub_j2a", tarif: "business", beginn: 1890864000, ende: 1893456000, zahlungsart: "pm_j2a" })],
      accounts: { setStatus: async (t, st) => setStatusCalls.push([t, st]) },
      provision: async (t) => { provisionCalls.push(t); return { ok: true, wert: { reason: "queued" } }; },
    }),
  );
  assert.equal(store.tenantSubscription(tenantId).subscriptionId, "sub_j2a");
  assert.equal(store.tenantSubscription(tenantId).currentPeriodEnd, 1893456000);
  assert.equal(store.tenantStripe(tenantId).customerId, "cus_j2a", "Karte via Fake gebunden");
  assert.deepEqual(setStatusCalls, [[tenantId, "active"]]);
  assert.deepEqual(provisionCalls, [tenantId], "Provisioning ausgeloest");
  assert.equal(
    store.tenantBudgetSnapshot(tenantId, config.billing).capCents,
    900,
    "verkaufte Business-Decke ungekuerzt (KS-P9: keine Klemme auf die Plattform-Zahl)",
  );
  const clampLines = warnLines.filter((l) => l.includes("grund=clamp"));
  assert.deepEqual(clampLines, [], `keine Klemm-WARN mehr erwartet, war:\n${warnLines.join("\n")}`);
});

test("(j2b) KS-P9: Abgleich-Pfad der Rueckkehr (business) laeuft durch, Decke bleibt 900 (KEINE Klemm-WARN)", async () => {
  const { store } = await makeTestStore();
  const tenantId = "t_j2b";
  const s = store.load();
  ops.registerTenant(s, tenantId, { firstName: "J2B" });
  store.setTenantStripe(tenantId, { customerId: "cus_j2b" });
  const provisionCalls = [];
  let result;
  const warnLines = await captureWarn(async () => {
    result = await aboUeberAbgleich({
      store,
      config,
      tenant: tenantId,
      planSlug: "business",
      aboKennung: "sub_j2b",
      zahlungsart: { id: "pm_j2b", object: "payment_method", type: "card" },
      provision: async (t) => { provisionCalls.push(t); return { ok: true, wert: { reason: "queued" } }; },
    });
  });
  assert.equal(result.ergebnis, "aktiv", "Abgleich laeuft vollstaendig durch (kein Wurf)");
  assert.equal(store.tenantStripe(tenantId).paymentMethodId, "pm_j2b", "Karte aus dem Abo gebunden");
  assert.deepEqual(provisionCalls, [tenantId], "Provisioning ausgeloest");
  assert.equal(store.tenantBudgetSnapshot(tenantId, config.billing).capCents, 900, "Decke ungekuerzt");
  const clampLines = warnLines.filter((l) => l.includes("grund=clamp"));
  assert.deepEqual(clampLines, [], `keine Klemm-WARN mehr erwartet, war:\n${warnLines.join("\n")}`);
});

test("(j4) planCapUnderivableFindings: werfender capForSlug -> fatal:true PLAN_CAP_UNDERIVABLE (kein Wurf)", () => {
  let findings;
  assert.doesNotThrow(() => {
    findings = bootGuardMod.planCapUnderivableFindings({
      slugs: ["starter", "enterprise"],
      capForSlug: (slug) => planCapThatThrows(slug),
    });
  });
  assert.equal(findings.length, 1, `genau EIN Finding erwartet, war: ${JSON.stringify(findings)}`);
  assert.equal(findings[0].fatal, true);
  assert.equal(findings[0].code, bootGuardMod.PLAN_CAP_FINDING.PLAN_CAP_UNDERIVABLE);
  assert.match(findings[0].message, /enterprise/);
});

function planCapThatThrows(slug) {
  if (slug === "starter") return 300;
  throw new Error(`planCapCents: unbekannter Plan-Slug '${slug}'`);
}
