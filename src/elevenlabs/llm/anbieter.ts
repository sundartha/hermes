import { config } from "../../config.ts";
import { LLM_PROVIDER, LLM_PROVIDER_VALUES } from "../../begriffe/eingang.ts";
import { anthropicErrors, createAnthropicProvider } from "./adapters/anthropic.ts";
import { createDeepseekProvider, deepseekErrors } from "./adapters/deepseek.ts";

type AnthropicProvider = ReturnType<typeof createAnthropicProvider>;
type DeepseekProvider = ReturnType<typeof createDeepseekProvider>;
type AdapterOptionen = Omit<
  NonNullable<Parameters<typeof createAnthropicProvider>[0]> &
    Parameters<typeof createDeepseekProvider>[0],
  "apiKey" | "baseUrl" | "extraBody"
>;

const ADAPTERS = Object.freeze({
  [LLM_PROVIDER.ANTHROPIC]: Object.freeze({
    create: (options: AdapterOptionen) =>
      createAnthropicProvider({ ...options, apiKey: config.llm.anthropicApiKey }),
    errors: anthropicErrors,
  }),
  [LLM_PROVIDER.OPENAI_KOMPATIBEL]: Object.freeze({
    create: (options: AdapterOptionen) =>
      createDeepseekProvider({
        ...options,
        apiKey: config.llm.llmApiKey,
        baseUrl: config.llm.llmBaseUrl,
        extraBody: config.llm.llmExtraBody,
      }),
    errors: deepseekErrors,
  }),
});

function adapterEntry(provider: string) {
  const known = LLM_PROVIDER_VALUES.find((value) => value === provider);
  if (!known)
    throw new Error(
      `LLM_PROVIDER '${provider}' nicht unterstuetzt (gueltig: ${LLM_PROVIDER_VALUES.join("|")})`,
    );
  return ADAPTERS[known];
}

export function createLlmProvider(options: AdapterOptionen = {}): AnthropicProvider | DeepseekProvider {
  return adapterEntry(config.llm.llmProvider).create(options);
}

export function activeLlmErrors(): typeof anthropicErrors | typeof deepseekErrors {
  return adapterEntry(config.llm.llmProvider).errors;
}
