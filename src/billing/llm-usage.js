import { konfiguration } from "./konfiguration-bei-bedarf.ts";
import * as store from "../store.js";
import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { aiCostCents, inputTokensOf, tokenCostMicroCents } from "../store.js";

function meterAiTokens({ tenantId, callId, tokens }) {
  const schreiben = store.recordUsageEventOhneVormerkung ?? store.recordUsageEvent;
  return schreiben({
    tenantId,
    callId,
    kind: USAGE_EVENT_KIND.AI_TOKEN,
    quantity: inputTokensOf(tokens) + tokens.outputTokens,
    costCents: aiCostCents(tokens, konfiguration().llm),
    costMicroCents: tokenCostMicroCents(tokens, konfiguration().llm),
  });
}

function billedTokens(usage) {
  return {
    inputUncachedTokens: usage.inputUncachedTokens,
    inputCacheWriteTokens: usage.inputCacheWriteTokens,
    inputCacheReadTokens: usage.inputCacheReadTokens,
    outputTokens: usage.outputTokens,
    model: usage.billingModelId,
  };
}

export async function bookTokenUsage({ tenantId, callId, usage }) {
  const tokens = billedTokens(usage);
  await store.trackUsage(tenantId, tokens, konfiguration().llm);
  await meterAiTokens({ tenantId, callId, tokens });
}

export function bookEstimatedTokenUsage({ tenantId, usage }) {
  return store.trackUsage(tenantId, billedTokens(usage), konfiguration().llm);
}

const ESTIMATE_CHARS_PER_TOKEN = 3;

export function estimatedAbortUsage({ promptChars, maxTokens, billingModelId }) {
  return {
    inputUncachedTokens: Math.ceil(promptChars / ESTIMATE_CHARS_PER_TOKEN),
    inputCacheWriteTokens: 0,
    inputCacheReadTokens: 0,
    outputTokens: maxTokens,
    estimated: true,
    billingModelId,
  };
}

export function bookResearchSearchFee({ tenantId, searches }) {
  if (!searches) return Promise.resolve(false);
  return store.addResearchFeeCostCents(tenantId, searches * konfiguration().research.researchSearchFeeCents);
}

export function bookLookupSearchFee({ tenantId }) {
  return store.addResearchFeeCostCents(tenantId, konfiguration().research.lookupSearchFeeCents);
}
