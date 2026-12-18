import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  setTenantBudget,
  addVoiceUsageCostCents,
  stampBudgetPeriod,
  bookCostCorrectionCents,
  NO_CHARGE_ANCHORS,
  tenantBudgetSnapshot,
  budgetExceeded,
} from "../../src/store/state-ops.js";
import { emptyUsage } from "../../src/store.js";
import { PRICES } from "../_prices.js";
import { fehlerausgabeVon } from "../gemeinsam/fehlerausgabe.js";

const TENANT = "ks_p4_tenant";
const CAP_CENTS = 900;
const JULY_ISO = "2026-07-19T10:00:00.000Z";
const PERIOD_START = "2026-07-01T00:00:00.000Z";

const FLAG_OFF = PRICES;
const FLAG_ON = { ...PRICES, budgetMonthEnabled: true };

function periodeFixture() {
  const s = makeDefaultState();
  setTenantBudget(s, TENANT, { budgetCents: CAP_CENTS, hardCapCents: CAP_CENTS });
  addVoiceUsageCostCents(s, TENANT, 900, JULY_ISO);
  stampBudgetPeriod(s, TENANT, PERIOD_START);
  addVoiceUsageCostCents(s, TENANT, 100, JULY_ISO);
  return s;
}

function liveFixture() {
  const s = makeDefaultState();
  setTenantBudget(s, TENANT, { budgetCents: CAP_CENTS, hardCapCents: CAP_CENTS });
  addVoiceUsageCostCents(s, TENANT, 1284, JULY_ISO);
  stampBudgetPeriod(s, TENANT, PERIOD_START);
  bookCostCorrectionCents(s, { tenantId: TENANT, deltaCents: -861, chargeAnchors: NO_CHARGE_ANCHORS, nowIso: JULY_ISO });
  return s;
}

const FIXTURES = [
  { name: "PERIODE", build: periodeFixture, cfg: FLAG_OFF },
  { name: "LIVE", build: liveFixture, cfg: FLAG_ON },
];

test("T4 budgetExceeded folgt derselben Achse wie snapshot.spentCents", () => {
  for (const { name, build, cfg } of FIXTURES) {
    const s = build();
    const snapshot = tenantBudgetSnapshot(s, TENANT, cfg, JULY_ISO);
    assert.equal(
      budgetExceeded(s, TENANT, cfg, JULY_ISO),
      snapshot.spentCents >= snapshot.capCents,
      `${name}: budgetExceeded und der Snapshot muessen dieselbe Verbrauchszahl gegen dieselbe Decke pruefen`,
    );
  }
});

function stateWithUsage(tenantId, overrides) {
  const s = makeDefaultState();
  setTenantBudget(s, tenantId, { budgetCents: CAP_CENTS, hardCapCents: CAP_CENTS });
  s.usage[tenantId] = { ...emptyUsage(), ...overrides };
  return s;
}

test("T5 vergifteter Lebenszeit-Zaehler bei gesunder Gate-Groesse: Snapshot liefert null (nicht die Gate-Zahl)", () => {
  const s = stateWithUsage(TENANT, {
    costCents: NaN,
    spendMonthKey: "2026-07",
    spendMonthCostCents: 50,
  });
  const snapshot = tenantBudgetSnapshot(s, TENANT, FLAG_ON, JULY_ISO);
  assert.equal(snapshot.spentCents, null, "eine Fassung, die nur die Lesequelle wechselt (ohne den zweiseitigen Riegel), wuerde hier 50 liefern");
  assert.equal(snapshot.remainingCents, null);
});

test("T5b Gegenprobe: vergiftete Gate-Groesse bei gesundem Lebenszeit-Zaehler liefert ebenfalls null", () => {
  const s = stateWithUsage(TENANT, {
    costCents: 50,
    spendMonthKey: "2026-07",
    spendMonthCostCents: NaN,
  });
  const snapshot = tenantBudgetSnapshot(s, TENANT, FLAG_ON, JULY_ISO);
  assert.equal(snapshot.spentCents, null);
  assert.equal(snapshot.remainingCents, null);
});

test("T6 tenantBudgetSnapshot loggt NICHT bei einem vergifteten Bucket - budgetExceeded loggt weiterhin", () => {
  const s = stateWithUsage(TENANT, {
    costCents: NaN,
    spendMonthKey: "2026-07",
    spendMonthCostCents: 50,
  });
  const snapshotLog = fehlerausgabeVon(() => tenantBudgetSnapshot(s, TENANT, FLAG_ON, JULY_ISO)).join("\n");
  assert.equal(snapshotLog, "", "die Anzeige-Kante teilt den Riegel, aber nicht das Log (sonst Log-Flut bei /api/state)");

  const gateLog = fehlerausgabeVon(() => budgetExceeded(s, TENANT, FLAG_ON, JULY_ISO)).join("\n");
  assert.match(gateLog, /grund=usage_korrupt/, "die GATE-Kante loggt weiterhin (Gegenprobe: der Riegel selbst ist unveraendert)");
});
