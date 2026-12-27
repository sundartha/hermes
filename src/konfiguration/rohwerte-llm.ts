import { DEFAULT_LLM_PROVIDER, LLM_PROVIDER, LLM_PROVIDER_VALUES } from "../begriffe/eingang.ts";
import { MS_PER_MINUTE } from "../utils/eingang.ts";
import type { umgebungMit } from "./umgebung.ts";

const ANTHROPIC_STANDARDMODELL = "claude-haiku-4-5";
const TEXTE_FRIST_MS = 8000;
const ERGEBNIS_FRIST_MS = 20_000;
const TEXTE_SPERRFENSTER_MINUTEN = 10;

export function rohwerteLlm(
  env: {
    ANTHROPIC_API_KEY?: string | undefined;
    LLM_PROVIDER?: string | undefined;
    LLM_BASE_URL?: string | undefined;
    LLM_API_KEY?: string | undefined;
    LLM_EXTRA_BODY?: string | undefined;
    LLM_MODEL?: string | undefined;
    LLM_REQUEST_TIMEOUT_MS?: string | undefined;
    LLM_MAX_RETRIES?: string | undefined;
    LLM_BACKOFF_MS?: string | undefined;
    LLM_BREAKER_THRESHOLD?: string | undefined;
    LLM_BREAKER_WINDOW_MS?: string | undefined;
    LLM_BREAKER_COOLDOWN_MS?: string | undefined;
    PRECALL_BRIEFING_MODEL?: string | undefined;
    PRECALL_BRIEFING_TIMEOUT_MS?: string | undefined;
    CALL_SUMMARY_TIMEOUT_MS?: string | undefined;
  },
  {
    adresseEnv,
    enumEnv,
    jsonObjektEnv,
    numEnv,
    schluesselEnv,
    textEnv,
  }: Pick<
    ReturnType<typeof umgebungMit>,
    "adresseEnv" | "enumEnv" | "jsonObjektEnv" | "numEnv" | "schluesselEnv" | "textEnv"
  >,
): {
  anthropicApiKey: string;
  llmProvider: string;
  llmBaseUrl: string;
  llmApiKey: string;
  llmExtraBody: Record<string, unknown>;
  llmModel: string;
  llmRequestTimeoutMs: number | undefined;
  llmMaxRetries: number | undefined;
  llmBackoffMs: number | undefined;
  llmBreakerThreshold: number | undefined;
  llmBreakerWindowMs: number | undefined;
  llmBreakerCooldownMs: number | undefined;
  briefingModel: string;
  briefingTimeoutMs: number;
  summaryTimeoutMs: number | undefined;
  texteFristMs: number;
  ergebnisFristMs: number;
  texteSperrfensterMs: number;
} {
  const llmProvider = enumEnv("LLM_PROVIDER", env.LLM_PROVIDER, {
    allowed: LLM_PROVIDER_VALUES,
    fallback: DEFAULT_LLM_PROVIDER,
  });
  const llmModel = textEnv(env.LLM_MODEL, llmProvider === LLM_PROVIDER.ANTHROPIC ? ANTHROPIC_STANDARDMODELL : "");
  return {
    anthropicApiKey: env.ANTHROPIC_API_KEY ?? "",
    llmProvider,
    llmBaseUrl: adresseEnv("LLM_BASE_URL", env.LLM_BASE_URL, {
      beispiel: "https://api.mistral.ai/v1",
    }),
    llmApiKey: schluesselEnv("LLM_API_KEY", env.LLM_API_KEY),
    llmExtraBody: jsonObjektEnv("LLM_EXTRA_BODY", env.LLM_EXTRA_BODY),
    llmModel,

    llmRequestTimeoutMs: numEnv("LLM_REQUEST_TIMEOUT_MS", env.LLM_REQUEST_TIMEOUT_MS, {
      fallback: 3500,
      min: 1,
    }),
    llmMaxRetries: numEnv("LLM_MAX_RETRIES", env.LLM_MAX_RETRIES, { fallback: 2, min: 0 }),
    llmBackoffMs: numEnv("LLM_BACKOFF_MS", env.LLM_BACKOFF_MS, { fallback: 250, min: 0 }),
    llmBreakerThreshold: numEnv("LLM_BREAKER_THRESHOLD", env.LLM_BREAKER_THRESHOLD, {
      fallback: 5,
      min: 1,
    }),
    llmBreakerWindowMs: numEnv("LLM_BREAKER_WINDOW_MS", env.LLM_BREAKER_WINDOW_MS, {
      fallback: 10000,
      min: 1,
    }),
    llmBreakerCooldownMs: numEnv("LLM_BREAKER_COOLDOWN_MS", env.LLM_BREAKER_COOLDOWN_MS, {
      fallback: 30000,
      min: 1,
    }),

    briefingModel: textEnv(env.PRECALL_BRIEFING_MODEL, llmModel),
    briefingTimeoutMs: numEnv("PRECALL_BRIEFING_TIMEOUT_MS", env.PRECALL_BRIEFING_TIMEOUT_MS, {
      fallback: 3000,
      min: 1,
    }),

    summaryTimeoutMs: numEnv("CALL_SUMMARY_TIMEOUT_MS", env.CALL_SUMMARY_TIMEOUT_MS, {
      fallback: 20000,
      min: 1,
    }),

    texteFristMs: TEXTE_FRIST_MS,
    ergebnisFristMs: ERGEBNIS_FRIST_MS,
    texteSperrfensterMs: TEXTE_SPERRFENSTER_MINUTEN * MS_PER_MINUTE,
  };
}
