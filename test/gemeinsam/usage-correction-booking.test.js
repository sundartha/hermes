import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  usageFor,
  convertProviderMicroToBucketCents,
} from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { isBookableCents, isCorrectionCents } from "../../src/begriffe/abrechnung.ts";
import { fehlerausgabeVon } from ".././gemeinsam/fehlerausgabe.js";

const TENANT_A = "tenant_a";
const JULY_ISO = "2026-07-19T10:00:00.000Z";

const NEUTRAL_RATE = 1_000_000;

function seedUsage(s, tenantId, overrides = {}) {
  s.usage[tenantId] = { ...makeDefaultState().usage[BOOTSTRAP_TENANT_ID], ...overrides };
  return usageFor(s, tenantId);
}

test("Praedikate: isBookableCents(-1)===false bleibt unveraendert; isCorrectionCents traegt beliebiges Vorzeichen, aber nur Ganzzahl+endlich", () => {
  assert.equal(isBookableCents(-1), false, "isBookableCents wird NICHT aufgeweicht");
  assert.equal(isCorrectionCents(-1), true, "Korrektur darf negativ sein");
  assert.equal(isCorrectionCents(0), true);
  assert.equal(isCorrectionCents(5), true);
  assert.equal(isCorrectionCents(1.5), false, "keine Bruchteile");
  assert.equal(isCorrectionCents(NaN), false);
  assert.equal(isCorrectionCents(Infinity), false);
  assert.equal(isCorrectionCents(-Infinity), false);
});

import { trackUsage, addVoiceUsageCostCents, addResearchFeeCostCents } from "../../src/store/state-ops.js";
import { PRICES, tokensOf } from ".././_prices.js";

test("verworfene Buchung nennt die Kante samt Mandant im Betriebslog", () => {
  const s = makeDefaultState();
  const voice = fehlerausgabeVon(() => addVoiceUsageCostCents(s, TENANT_A, NaN, JULY_ISO)).join("\n");
  assert.match(voice, /kante=addVoiceUsageCostCents tenant:tenant_a wert=NaN/);
  const research = fehlerausgabeVon(() => addResearchFeeCostCents(s, TENANT_A, -1, JULY_ISO)).join("\n");
  assert.match(research, /kante=addResearchFeeCostCents tenant:tenant_a wert=-1/);
  const tokens = fehlerausgabeVon(() =>
    trackUsage(s, TENANT_A, { ...tokensOf(10), outputTokens: NaN }, PRICES, JULY_ISO),
  ).join("\n");
  assert.match(tokens, /kante=trackUsage tenant:tenant_a wert=NaN/);
});

test("Buchung mit unlesbarem Zeitstempel zaehlt im gespeicherten Monat weiter", () => {
  const s = makeDefaultState();
  seedUsage(s, TENANT_A, { costCents: 10, spendMonthKey: "2026-07", spendMonthCostCents: 10 });
  addVoiceUsageCostCents(s, TENANT_A, 5, "kein-datum");
  const usage = usageFor(s, TENANT_A);
  assert.equal(usage.costCents, 15);
  assert.equal(usage.spendMonthKey, "2026-07");
  assert.equal(usage.spendMonthCostCents, 15);
});

const GUELTIGER_REST = 500_000_000_000;
const REST_TEILER = 1_000_000_000_000;

test("Gespeicherter Umrechnungsrest: nur eine Ganzzahl von 0 bis unter eine Cent-Einheit zaehlt, alles andere wird zu 0", () => {
  const tabelle = [
    [GUELTIGER_REST, GUELTIGER_REST],
    [0, 0],
    [REST_TEILER - 1, REST_TEILER - 1],
    [REST_TEILER, 0],
    [2 * REST_TEILER, 0],
    [-5, 0],
    [1.5, 0],
    [NaN, 0],
    [undefined, 0],
  ];
  for (const [gespeichert, erwartet] of tabelle) {
    const r = convertProviderMicroToBucketCents({ remMicro: gespeichert, actualCostMicroCents: 0, providerToBucketRateMicro: NEUTRAL_RATE });
    assert.deepEqual(r, { bucketCents: 0, remMicro: erwartet }, `Rest ${gespeichert}`);
  }
});

