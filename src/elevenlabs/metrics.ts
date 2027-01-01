import { z } from "zod";
import { config } from "../config.ts";
import { LOG_PREFIX } from "../utils/eingang.ts";

export { LOG_PREFIX };

const METRICS_KONFIG = z.object({ metrics: z.object({ metricsEnabled: z.boolean() }) });

const LLM_OPTIONAL_FIELDS = Object.freeze([
  "callId",
  "input_tokens",
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
  "output_tokens",
] as const);

type Log = (kind: string, payload: object) => void;

interface MetricsOptions {
  enabled?: boolean;
  log?: Log;
}

type LlmOptionalFeld = (typeof LLM_OPTIONAL_FIELDS)[number];

type LlmCallEingabe = {
  outcome: unknown;
  attempts: unknown;
  latencyMs?: unknown;
  breakerState: unknown;
} & Partial<Record<LlmOptionalFeld, unknown>>;

const defaultLog: Log = (kind, payload) => {
  console.log(`${LOG_PREFIX} ${kind} ${JSON.stringify(payload)}`);
};

interface Metrics {
  llmCall: (eingabe: LlmCallEingabe) => void;
  logCallDenied: (eingabe: { grund: unknown; country: unknown; language: unknown }) => void;
  logCallCapacity: (eingabe: { detail: unknown }) => void;
}

export function createMetrics({
  enabled = METRICS_KONFIG.parse(config).metrics.metricsEnabled,
  log = defaultLog,
}: MetricsOptions = {}): Metrics {
  function llmCall({
    outcome,
    attempts,
    latencyMs,
    breakerState,
    ...optional
  }: LlmCallEingabe): void {
    if (!enabled) return;
    const payload: Record<string, unknown> = { outcome, attempts, latencyMs, breakerState };
    for (const field of LLM_OPTIONAL_FIELDS) {
      if (optional[field] !== undefined) payload[field] = optional[field];
    }
    log("llm", payload);
  }

  function logCallDenied({ grund, country, language }: { grund: unknown; country: unknown; language: unknown }): void {
    if (!enabled) return;
    log("call_denied", { grund, country, language });
  }

  function logCallCapacity({ detail }: { detail: unknown }): void {
    if (!enabled) return;
    log("call_capacity", { detail });
  }

  return {
    llmCall,
    logCallDenied,
    logCallCapacity,
  };
}

export const metrics = createMetrics();
