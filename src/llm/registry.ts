import { config } from "../config.ts";
import { LLM_PROVIDER, LLM_PROVIDER_VALUES, usableFallbackProvider } from "../begriffe/llm-provider.ts";
import { anthropicErrors, createAnthropicProvider } from "./adapters/anthropic.ts";
import { createDeepseekProvider, deepseekErrors } from "./adapters/deepseek.ts";
import { billingBlocked, markBillingBlocked } from "./billing-latch.ts";
import { jetztMs } from "../utils/zeitquelle.ts";

type AnthropicProvider = ReturnType<typeof createAnthropicProvider>;
type DeepseekProvider = ReturnType<typeof createDeepseekProvider>;
type AdapterOptionen = NonNullable<Parameters<typeof createAnthropicProvider>[0]> &
  NonNullable<Parameters<typeof createDeepseekProvider>[0]>;
type Anfrage = Parameters<AnthropicProvider["complete"]>[0] & Parameters<DeepseekProvider["complete"]>[0];
type Senke = Parameters<AnthropicProvider["completeStream"]>[1] & Parameters<DeepseekProvider["completeStream"]>[1];
interface LatchErgebnis {
  blockedProvider: string;
  nextProvider: string;
  cooldownMs: number;
  freshlyLatched: ReturnType<typeof markBillingBlocked>;
}
type Abrechnungsfehler = Parameters<typeof anthropicErrors.isBillingError>[0];

type LatchRoutedProvider = ReturnType<typeof makeLatchRoutedProvider>;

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

function adapterEntry(provider: string) {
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

function routedProviderId(nowMs: number) {
  const primary = config.llm.llmProvider;
  const fallback = fallbackProviderId();
  if (!fallback) return primary;
  if (!billingBlocked({ provider: primary, nowMs })) return primary;
  return fallback;
}

function buildAdapter(provider: string, options: AdapterOptionen) {
  const entry = adapterEntry(provider);
  return entry.create({ ...options, apiKey: entry.apiKey() });
}

function makeLatchRoutedProvider({
  primary,
  primaryAdapter,
  fallbackAdapter,
}: {
  primary: string;
  primaryAdapter: AnthropicProvider | DeepseekProvider;
  fallbackAdapter: AnthropicProvider | DeepseekProvider;
}) {
  const current = () => (routedProviderId(jetztMs()) === primary ? primaryAdapter : fallbackAdapter);
  return {
    complete: (request: Anfrage) => current().complete(request),
    completeStream: (request: Anfrage, sink: Senke) => current().completeStream(request, sink),
    errors: {
      isTransient: (err: unknown) => current().errors.isTransient(err),
      isBillingError: (err: Abrechnungsfehler) => current().errors.isBillingError(err),
    },
  };
}

export function createLlmProvider(options: AdapterOptionen = {}): AnthropicProvider | DeepseekProvider | LatchRoutedProvider {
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

export function activeLlmErrors(): typeof anthropicErrors | typeof deepseekErrors {
  return adapterEntry(routedProviderId(jetztMs())).errors;
}

export function latchBillingBlockedProvider(nowMs: number): LatchErgebnis | null {
  if (!fallbackProviderId()) return null;
  const blockedProvider = routedProviderId(nowMs);
  const cooldownMs = config.llm.llmBillingLatchCooldownMs;
  const freshlyLatched = markBillingBlocked({ provider: blockedProvider, nowMs, cooldownMs });
  return { blockedProvider, nextProvider: routedProviderId(nowMs), cooldownMs, freshlyLatched };
}
