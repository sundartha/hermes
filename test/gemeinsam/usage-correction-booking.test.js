import { test } from "node:test";
import assert from "node:assert/strict";
import { convertProviderMicroToBucketCents } from "../../src/store/state-ops.js";
import { isBookableCents, isCorrectionCents } from "../../src/begriffe/abrechnung.ts";
import { fehlerausgabeVonAsync } from ".././gemeinsam/fehlerausgabe.js";

const TENANT_A = "tenant_a";

const NEUTRAL_RATE = 1_000_000;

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

import { PRICES, tokensOf } from ".././_prices.js";
import { makePgTestStore } from "../pg-helpers.js";

test("verworfene Buchung nennt die Kante samt Mandant im Betriebslog und bucht nichts", async () => {
  const { store } = await makePgTestStore();
  const research = (await fehlerausgabeVonAsync(() => store.addResearchFeeCostCents(TENANT_A, -1))).join("\n");
  assert.match(research, /kante=addResearchFeeCostCents tenant:tenant_a wert=-1/);
  const tokens = (
    await fehlerausgabeVonAsync(() => store.trackUsage(TENANT_A, { ...tokensOf(10), outputTokens: NaN }, PRICES))
  ).join("\n");
  assert.match(tokens, /kante=trackUsage tenant:tenant_a wert=NaN/);
  const verbrauch = await store.usageOf(TENANT_A);
  assert.deepEqual([verbrauch.costCents, verbrauch.inputTokens], [0, 0], "verworfene Buchungen zaehlen nicht");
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

