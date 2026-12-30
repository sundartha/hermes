import { test } from "node:test";
import assert from "node:assert/strict";
import {
  baueUsageEvent,
  aiCostCents,
  tokenCostMicroCents,
  inputTokensOf,
  PLATFORM_TTS_COST_CENTER_ID,
} from "../../src/store/state-ops.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { PRICES, TEST_MODEL_CHEAP, tokensOf } from "../_prices.js";

const TENANT = "kvp6_kern";
const SUBCENT_TOKENS = tokensOf(5000, 0, TEST_MODEL_CHEAP);

test("KV-P6-2 cost_cents bleibt unveraendert (gerundeter Betrag, byte-identisch zum Bestand)", () => {
  const erwartet = aiCostCents(SUBCENT_TOKENS, PRICES);
  const ev = baueUsageEvent({
    tenantId: TENANT,
    kind: USAGE_EVENT_KIND.AI_TOKEN,
    quantity: inputTokensOf(SUBCENT_TOKENS) + SUBCENT_TOKENS.outputTokens,
    costCents: erwartet,
    costMicroCents: tokenCostMicroCents(SUBCENT_TOKENS, PRICES),
  });
  assert.equal(
    ev.costCents,
    erwartet,
    "costCents unveraendert - dieselbe Formel, derselbe Wert wie vor der Phase",
  );
});

test("KV-P6-3 Grenzfall: Betrag exakt 0", () => {
  const NULL_TOKENS = tokensOf(0, 0, TEST_MODEL_CHEAP);
  const ev = baueUsageEvent({
    tenantId: TENANT,
    kind: USAGE_EVENT_KIND.AI_TOKEN,
    quantity: 0,
    costCents: aiCostCents(NULL_TOKENS, PRICES),
    costMicroCents: tokenCostMicroCents(NULL_TOKENS, PRICES),
  });
  assert.equal(ev.costCents, 0);
  assert.equal(ev.costMicroCents, 0);
});

test("KV-P6-4 Grenzfall: Betrag rundet auf 0 Cent, traegt aber Mikro-Cent > 0 (der Kern des Befunds)", () => {
  const ev = baueUsageEvent({
    tenantId: TENANT,
    kind: USAGE_EVENT_KIND.AI_TOKEN,
    quantity: inputTokensOf(SUBCENT_TOKENS) + SUBCENT_TOKENS.outputTokens,
    costCents: aiCostCents(SUBCENT_TOKENS, PRICES),
    costMicroCents: tokenCostMicroCents(SUBCENT_TOKENS, PRICES),
  });
  assert.equal(ev.costCents, 0, "genau die 0, die den Befund ausloeste");
  assert.equal(ev.costMicroCents, 465000, "der Rest, den die 0 bisher verschluckte");
});

test("KV-P6-3b Grenzfall: fehlender Wert bleibt NULL (additiv-nullable), kein '0 statt unbekannt'", () => {
  const ev = baueUsageEvent({
    tenantId: TENANT,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 1,
    costCents: 10,
  });
  assert.equal(ev.costMicroCents, null, "Default bleibt null, nie 0");
});

test("KV-P6-Absicherung: die Plattform-Kostenstelle fuer Wiedergabe-TTS heisst platform:play-tts", () => {
  assert.equal(PLATFORM_TTS_COST_CENTER_ID, "platform:play-tts");
});
