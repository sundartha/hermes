import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as stateOps from "../../src/store/state-ops.js";
import {
  makeDefaultState,
  addVoiceUsageCostCents,
  budgetExceeded,
  claimPlatformSpendWarning,
  setTenantBudget,
} from "../../src/store/state-ops.js";

let storeFacade;

before(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-ks-p9-"));
  await import("../../src/config.ts");
  storeFacade = await import("../../src/store.js");
});

const TENANT_A = "ks_p9_tenant_a";
const TENANT_B = "ks_p9_tenant_b";
const TENANT_CAP_CENTS = 1000;
const PLATFORM_CENTS = 1200;
const SPENT_PER_TENANT_CENTS = 900;
const JULY_ISO = "2026-07-15T10:00:00.000Z";

const CFG = {
  platformSpendCapCents: PLATFORM_CENTS,
  defaultTenantBudgetCents: 0,
  budgetMonthEnabled: false,
  platformSpendWarnPercent: 80,
};

function stateWithTwoTenantsOverPlatformSum() {
  const s = makeDefaultState();
  for (const tenantId of [TENANT_A, TENANT_B]) {
    setTenantBudget(s, tenantId, { budgetCents: TENANT_CAP_CENTS, hardCapCents: TENANT_CAP_CENTS });
    addVoiceUsageCostCents(s, tenantId, SPENT_PER_TENANT_CENTS);
  }
  return s;
}

test("KS-P9 (1): Summe weit ueber der Plattform-Zahl - beide Tenants bleiben frei", () => {
  const s = stateWithTwoTenantsOverPlatformSum();
  assert.equal(
    stateOps.gatePlatformUsageCents(s, CFG, JULY_ISO),
    2 * SPENT_PER_TENANT_CENTS,
    "Vorbedingung: die Plattform-Summe (1800) liegt weit ueber der Plattform-Zahl (1200)",
  );
  assert.equal(budgetExceeded(s, TENANT_A, CFG, JULY_ISO), false, "A unter der EIGENEN Decke -> frei");
  assert.equal(budgetExceeded(s, TENANT_B, CFG, JULY_ISO), false, "B unter der EIGENEN Decke -> frei");
});

test("KS-P9 (1b): die EIGENE Tenant-Decke sperrt unveraendert (Gegenprobe zur Mutationsprobe)", () => {
  const s = stateWithTwoTenantsOverPlatformSum();
  addVoiceUsageCostCents(s, TENANT_A, TENANT_CAP_CENTS - SPENT_PER_TENANT_CENTS);
  assert.equal(budgetExceeded(s, TENANT_A, CFG, JULY_ISO), true, "eigene Decke erreicht -> gesperrt");
  assert.equal(budgetExceeded(s, TENANT_B, CFG, JULY_ISO), false, "B ist von A's Sperre unberuehrt");
});

test("KS-P9 (2): die Plattform-Warnung sieht die Summe der Plattform, genau einmal je Spend-Monat", () => {
  const s = stateWithTwoTenantsOverPlatformSum();
  const warning = claimPlatformSpendWarning(s, CFG, JULY_ISO);
  assert.deepEqual(
    warning,
    { totalCents: 2 * SPENT_PER_TENANT_CENTS, monthKey: "2026-07" },
    "Gate-Verbrauch der Plattform",
  );
  assert.equal(claimPlatformSpendWarning(s, CFG, JULY_ISO), null, "zweiter Aufruf im selben Spend-Monat: stumm");
});

test("KS-P9 (3): die Sperrpraedikate der Plattform-Achse sind aus state-ops und der Store-Fassade verschwunden", () => {
  const opsExports = Object.keys(stateOps);
  for (const name of ["globalBudgetExceeded", "globalReserveExceedsBudget"]) {
    assert.equal(opsExports.includes(name), false, `state-ops exportiert ${name} nicht mehr`);
    assert.equal(name in storeFacade, false, `die Store-Fassade traegt ${name} nicht mehr`);
  }
  assert.equal(typeof storeFacade.claimPlatformSpendWarning, "function");
});
