import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  baueUsageEvent,
  aiCostCents,
  tokenCostMicroCents,
  inputTokensOf,
  callCostEvidence,
  PLATFORM_TTS_COST_CENTER_ID,
} from "../../src/store/state-ops.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { USAGE_EVENT_KIND, MICRO_CENTS_PER_CENT } from "../../src/begriffe/abrechnung.ts";
import { PRICES, TEST_MODEL_CHEAP, tokensOf } from "../_prices.js";

const TENANT = "kvp6_kern";
const SUBCENT_TOKENS = tokensOf(5000, 0, TEST_MODEL_CHEAP);
const TURNS = 100;

test("KV-P6-1 Kerntest: 100 Turns unterhalb eines halben Cents - Ledger-Summe cost_micro_cents EXAKT gleich der Gate-Achse (inkl. Cent-Uebertraegen)", async () => {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, TENANT);
  let ledgerMicroSum = 0;
  for (let i = 0; i < TURNS; i++) {
    await store.trackUsage(TENANT, SUBCENT_TOKENS, PRICES);
    const costMicroCents = tokenCostMicroCents(SUBCENT_TOKENS, PRICES);
    baueUsageEvent({
      tenantId: TENANT,
      kind: USAGE_EVENT_KIND.AI_TOKEN,
      quantity: inputTokensOf(SUBCENT_TOKENS) + SUBCENT_TOKENS.outputTokens,
      costCents: aiCostCents(SUBCENT_TOKENS, PRICES),
      costMicroCents,
    });
    ledgerMicroSum += costMicroCents;
  }
  const usage = await store.usageOf(TENANT);
  assert.ok(
    usage.costCents > 0,
    "Fixture muss mindestens einen vollen Cent-Uebertrag ausloesen, sonst prueft der Test nur den bereits belegten Trivialfall",
  );
  const gateMicroTotal = usage.costCents * MICRO_CENTS_PER_CENT + usage.costMicroCentsRem;
  assert.equal(
    ledgerMicroSum,
    gateMicroTotal,
    "Ledger-Summe (cost_micro_cents) muss EXAKT der Gate-Achse entsprechen - Abweichung 0, nicht 'ungefaehr'",
  );
});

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

test("KV-P6-Absicherung: callCostEvidence liefert nur die Zeilen des Anrufs, nach Traeger sortiert", () => {
  const state = makeDefaultState();
  state.callCostEvidence.push(
    { callId: "call_a", traeger: "telnyx" },
    { callId: "call_b", traeger: "anthropic" },
    { callId: "call_a", traeger: "elevenlabs" },
  );
  assert.deepEqual(
    callCostEvidence(state, "call_a").map((zeile) => zeile.traeger),
    ["elevenlabs", "telnyx"],
  );
  assert.deepEqual(callCostEvidence(state, "call_unbekannt"), []);
});

test("KV-P6-Absicherung: die Plattform-Kostenstelle fuer Wiedergabe-TTS heisst platform:play-tts", () => {
  assert.equal(PLATFORM_TTS_COST_CENTER_ID, "platform:play-tts");
});
