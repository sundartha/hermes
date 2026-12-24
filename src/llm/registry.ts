import { config } from "../config.ts";
import { LLM_PROVIDER, LLM_PROVIDER_VALUES } from "../begriffe/llm-provider.ts";
import { anthropicErrors, createAnthropicProvider } from "./adapters/anthropic.ts";
import { createDeepseekProvider, deepseekErrors } from "./adapters/deepseek.ts";

type AnthropicProvider = ReturnType<typeof createAnthropicProvider>;
type DeepseekProvider = ReturnType<typeof createDeepseekProvider>;
type AdapterOptionen = NonNullable<Parameters<typeof createAnthropicProvider>[0]> &
  NonNullable<Parameters<typeof createDeepseekProvider>[0]>;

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

export function createLlmProvider(options: AdapterOptionen = {}): AnthropicProvider | DeepseekProvider {
  const entry = adapterEntry(config.llm.llmProvider);
  return entry.create({ ...options, apiKey: entry.apiKey() });
}

export function activeLlmErrors(): typeof anthropicErrors | typeof deepseekErrors {
  return adapterEntry(config.llm.llmProvider).errors;
}
