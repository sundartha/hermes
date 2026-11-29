import { config } from "../config.ts";
import { LLM_PROVIDER, LLM_PROVIDER_VALUES, usableFallbackProvider } from "./provider.ts";
import { anthropicErrors, createAnthropicProvider } from "./adapters/anthropic.ts";
import { createDeepseekProvider, deepseekErrors } from "./adapters/deepseek.ts";
import { billingBlocked, markBillingBlocked } from "./billing-latch.ts";

const ADAPTERS = Object.freeze({
  [LLM_PROVIDER.ANTHROPIC]: Object.freeze({
    create: createAnthropicProvider,
    errors: anthropicErrors,
    apiKey: () => config.llm.anthropicApiKey,
  }),
  [LLM_PROVIDER.DEEPSEEK]: Object.freeze({
    create: createDeepseekProvider,
    errors: deepseekErrors,
    apiKey: () => config.llm.deepseekApiKey,
  }),
});

const ADAPTER_BY_PROVIDER = new Map(Object.entries(ADAPTERS));

function adapterEntry(provider) {
  const entry = ADAPTER_BY_PROVIDER.get(provider);
  if (!entry)
    throw new Error(
      `LLM_PROVIDER '${provider}' nicht unterstuetzt (gueltig: ${LLM_PROVIDER_VALUES.join("|")})`,
    );
  return entry;
}

function fallbackProviderId() {
  return usableFallbackProvider({
    provider: config.llm.llmProvider,
    fallback: config.llm.llmProviderFallback,
  });
}

function routedProviderId(nowMs) {
  const primary = config.llm.llmProvider;
  const fallback = fallbackProviderId();
  if (!fallback) return primary;
  if (!billingBlocked({ provider: primary, nowMs })) return primary;
  return fallback;
}

function buildAdapter(provider, options) {
  const entry = adapterEntry(provider);
  return entry.create({ ...options, apiKey: entry.apiKey() });
}

function makeLatchRoutedProvider({ primary, primaryAdapter, fallbackAdapter }) {
  const current = () => (routedProviderId(Date.now()) === primary ? primaryAdapter : fallbackAdapter);
  return {
    complete: (request) => current().complete(request),
    completeStream: (request, sink) => current().completeStream(request, sink),
    errors: {
      isTransient: (err) => current().errors.isTransient(err),
      isBillingError: (err) => current().errors.isBillingError(err),
    },
  };
}

export function createLlmProvider(options = {}) {
  const primary = config.llm.llmProvider;
  const fallback = fallbackProviderId();
  const primaryAdapter = buildAdapter(primary, options);
  if (!fallback) return primaryAdapter;
  return makeLatchRoutedProvider({
    primary,
    primaryAdapter,
    fallbackAdapter: buildAdapter(fallback, options),
  });
}

export function activeLlmErrors() {
  return adapterEntry(routedProviderId(Date.now())).errors;
}

export function latchBillingBlockedProvider(nowMs) {
  if (!fallbackProviderId()) return null;
  const blockedProvider = routedProviderId(nowMs);
  const cooldownMs = config.llm.llmBillingLatchCooldownMs;
  const freshlyLatched = markBillingBlocked({ provider: blockedProvider, nowMs, cooldownMs });
  return { blockedProvider, nextProvider: routedProviderId(nowMs), cooldownMs, freshlyLatched };
}
