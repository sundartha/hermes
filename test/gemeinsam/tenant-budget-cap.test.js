import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  trackUsage,
  globalUsageTotals,
  usageFor,
  addResearchFeeCostCents,
} from "../../src/store/state-ops.js";
import { PRICES, TEST_MODEL_CHEAP, tokensOf } from ".././_prices.js";

const TENANT_A = "tenant_a";
const TENANT_B = "tenant_b";

const RATE = PRICES.modelPricesUsd[TEST_MODEL_CHEAP];

test("S1-1: addResearchFeeCostCents bucht ganze Cents exakt (kein Float-Drift)", () => {
  const s = makeDefaultState();
  addResearchFeeCostCents(s, TENANT_A, 250);
  assert.equal(usageFor(s, TENANT_A).costCents, 250);
  addResearchFeeCostCents(s, TENANT_A, 250);
  assert.equal(usageFor(s, TENANT_A).costCents, 500, "zweite Buchung addiert exakt, kein Rundungsfehler");
});

test("S1-1: globalUsageTotals summiert costCents als Ganzzahl ueber alle Tenant-Buckets", () => {
  const s = makeDefaultState();
  addResearchFeeCostCents(s, TENANT_A, 300);
  addResearchFeeCostCents(s, TENANT_B, 450);
  assert.equal(globalUsageTotals(s).costCents, 750, "Owner-Bucket ist 0, Summe = A+B");
});

test("S1-1: praezise Rekonstruktion aus costCents+costMicroCentsRem (kein per-Schritt-Rounding)", () => {
  const s = makeDefaultState();
  const turns = [
    [1000, 0],
    [777, 200],
    [12345, 6789],
    [1, 0],
    [999999, 999999],
  ];
  let preciseEurSum = 0;
  for (const [inTok, outTok] of turns) {
    trackUsage(s, TENANT_A, tokensOf(inTok, outTok), PRICES);
    preciseEurSum +=
      ((inTok / 1e6) * RATE.inPerMTok + (outTok / 1e6) * RATE.outPerMTok) * PRICES.usdToEur;
  }
  const bucket = usageFor(s, TENANT_A);
  const reconstructedEur = (bucket.costCents + bucket.costMicroCentsRem / 1e6) / 100;
  assert.ok(
    Math.abs(reconstructedEur - preciseEurSum) < 1e-9,
    "Mikro-Cent-Rest fuehrt die volle Praezision ueber die Inkremente mit",
  );
});

test("P1-BLOCKER: 200 Sub-Cent-Turns ergeben exakt 1 Cent (D7-Riegel verwirft sie nicht)", () => {
  const s = makeDefaultState();
  const SUBCENT_TOKENS = 54;
  const TURNS = 200;
  for (let i = 0; i < TURNS; i++) trackUsage(s, TENANT_A, tokensOf(SUBCENT_TOKENS, 0), PRICES);
  const bucket = usageFor(s, TENANT_A);
  assert.equal(bucket.costCents, 1, "voller Cent-Uebertrag gebucht");
  assert.equal(bucket.costMicroCentsRem, 4400, "Sub-Cent-Rest reist ungerundet mit");
});
