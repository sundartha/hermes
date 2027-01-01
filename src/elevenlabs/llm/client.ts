import { activeLlmAnbieter, activeLlmErrors, createLlmProvider, modellErgebnis } from "./anbieter.ts";
import { beginneMessung, ERGEBNIS, jetztMs, stelleWecker } from "../../utils/eingang.ts";
import type { metrics as Messwerte } from "../metrics.ts";

type Anbieter = ReturnType<typeof createLlmProvider>;
type Modellzug = Awaited<ReturnType<Anbieter["complete"]>>;
type Messpunkt = Parameters<typeof beginneMessung>[0];
type Metriken = Pick<typeof Messwerte, "llmCall">;
type Nutzung = Partial<Modellzug["usage"]>;
type Warten = (ms: number) => Promise<void>;

interface Messangaben {
  callId?: string | null;
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
}

interface Modellanfrage {
  [key: string]: unknown;
  model: string;
}

interface Schutzschaltergrenzen {
  llmBreakerThreshold: number;
  llmBreakerWindowMs: number;
  llmBreakerCooldownMs: number;
}

interface Clientgrenzen extends Schutzschaltergrenzen {
  llmRequestTimeoutMs: number;
  llmMaxRetries: number;
  llmBackoffMs: number;
}

interface Schutzschalter {
  state: () => "closed" | "open" | "half-open";
  isOpen: () => boolean;
  recordSuccess: () => void;
  recordFailure: () => void;
}

interface Wiederholung {
  max: number;
  baseMs: number;
  retryable: (err: unknown) => boolean;
  sleep: Warten;
  random: () => number;
}

interface LlmClient {
  complete: (anfrage: Modellanfrage & { callId?: string | null }) => Promise<Modellzug>;
}

const BACKOFF_FACTOR = 2;

const LLM_UNAVAILABLE_REASON = Object.freeze({
  CIRCUIT_OPEN: "circuit-open",
  RETRIES_EXHAUSTED: "retries-exhausted",
});

export class LlmUnavailableError extends Error {
  reason: string;
  ursache: unknown;

  constructor(reason: string, ursache?: unknown) {
    super(`LLM nicht verfuegbar: ${reason}`);
    this.name = "LlmUnavailableError";
    this.reason = reason;
    this.ursache = ursache;
  }
}

export function attemptReachedProvider(err: unknown): boolean {
  return err instanceof LlmUnavailableError && err.reason !== LLM_UNAVAILABLE_REASON.CIRCUIT_OPEN;
}

export const istSchutzschaltungOffen = (err: unknown): boolean =>
  err instanceof LlmUnavailableError && err.reason === LLM_UNAVAILABLE_REASON.CIRCUIT_OPEN;

export const isFristAblauf = (err: unknown): boolean =>
  activeLlmErrors().isTimeout(err instanceof LlmUnavailableError ? (err.ursache ?? err) : err);

function backoffDelay({ baseMs, attempt, random }: Pick<Wiederholung, "baseMs" | "random"> & { attempt: number }): number {
  const exp = baseMs * BACKOFF_FACTOR ** attempt;
  return Math.floor(random() * exp);
}

function makeBreaker(
  { threshold, windowMs, cooldownMs }: { threshold: number; windowMs: number; cooldownMs: number },
  now: () => number,
): Schutzschalter {
  let failures: number[] = [];
  let state: ReturnType<Schutzschalter["state"]> = "closed";
  let openedAt = 0;
  return {
    state: () => state,
    isOpen() {
      if (state !== "open") return false;
      if (now() - openedAt >= cooldownMs) {
        state = "half-open";
        return false;
      }
      return true;
    },
    recordSuccess() {
      failures = [];
      state = "closed";
    },
    recordFailure() {
      const failedAt = now();
      failures = failures.filter((ts) => failedAt - ts < windowMs);
      failures.push(failedAt);
      if (state === "half-open" || failures.length >= threshold) {
        state = "open";
        openedAt = failedAt;
      }
    },
  };
}

function makeClientBreaker({ llmBreakerThreshold, llmBreakerWindowMs, llmBreakerCooldownMs }: Schutzschaltergrenzen): Schutzschalter {
  return makeBreaker(
    {
      threshold: llmBreakerThreshold,
      windowMs: llmBreakerWindowMs,
      cooldownMs: llmBreakerCooldownMs,
    },
    jetztMs,
  );
}

async function withRetry<T>(
  fn: () => Promise<T>,
  { max, baseMs, retryable, sleep, random }: Wiederholung,
  breaker: Schutzschalter,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      const out = await fn();
      breaker.recordSuccess();
      return out;
    } catch (err) {
      const transient = retryable(err);
      if (transient) breaker.recordFailure();
      if (!transient || attempt >= max) throw err;
      const delay = backoffDelay({ baseMs, attempt, random });
      attempt += 1;
      await sleep(delay);
    }
  }
}

const noopMetrics: Metriken = { llmCall: () => undefined };
const defaultSleep: Warten = (ms) => new Promise((resolve) => stelleWecker(resolve, ms));

function metricsExtra(callId: string | null | undefined, usage?: Nutzung): Messangaben {
  const extra: Messangaben = {};
  if (callId !== undefined) extra.callId = callId;
  if (usage?.inputUncachedTokens) extra.input_tokens = usage.inputUncachedTokens;
  if (usage?.inputCacheWriteTokens) extra.cache_creation_input_tokens = usage.inputCacheWriteTokens;
  if (usage?.inputCacheReadTokens) extra.cache_read_input_tokens = usage.inputCacheReadTokens;
  if (usage?.outputTokens) extra.output_tokens = usage.outputTokens;
  return extra;
}

async function gemessenerVersuch(
  provider: Anbieter,
  { messpunkt, params }: { messpunkt: Messpunkt; params: Modellanfrage },
): Promise<Modellzug> {
  const beende = beginneMessung(messpunkt);
  let turn: Modellzug;
  try {
    turn = await provider.complete(params);
  } catch (err) {
    beende(modellErgebnis(err, provider.errors));
    throw err;
  }
  beende(ERGEBNIS.OK);
  return turn;
}

export function createLlmClient({
  config,
  zweck,
  sleep = defaultSleep,
  metrics = noopMetrics,
  messagesCreate,
}: {
  config: { llm: Clientgrenzen };
  zweck: string;
  sleep?: Warten;
  metrics?: Metriken;
  messagesCreate?: NonNullable<Parameters<typeof createLlmProvider>[0]>["messagesCreate"];
}): LlmClient {
  const provider = createLlmProvider({
    requestTimeoutMs: config.llm.llmRequestTimeoutMs,
    ...(messagesCreate && { messagesCreate }),
  });
  const messpunkt = { anbieter: activeLlmAnbieter(), vorgang: zweck };
  const providerIsTransient = (err: unknown): boolean => provider.errors.isTransient(err);
  const breaker = makeClientBreaker(config.llm);
  async function complete(anfrage: Parameters<LlmClient["complete"]>[0]): Promise<Modellzug> {
    const { callId, ...params } = anfrage;
    if (breaker.isOpen()) {
      metrics.llmCall({
        outcome: "breaker-open",
        attempts: 0,
        breakerState: "open",
        ...metricsExtra(callId),
      });
      throw new LlmUnavailableError(LLM_UNAVAILABLE_REASON.CIRCUIT_OPEN);
    }
    const startedAt = jetztMs();
    let attempts = 0;
    try {
      const turn = await withRetry(
        () => {
          attempts += 1;
          return gemessenerVersuch(provider, { messpunkt, params });
        },
        {
          max: config.llm.llmMaxRetries,
          baseMs: config.llm.llmBackoffMs,
          retryable: providerIsTransient,
          sleep,
          random: Math.random,
        },
        breaker,
      );
      metrics.llmCall({
        outcome: "success",
        attempts,
        latencyMs: jetztMs() - startedAt,
        breakerState: breaker.state(),
        ...metricsExtra(callId, turn.usage),
      });
      return turn;
    } catch (err) {
      const exhausted = providerIsTransient(err);
      metrics.llmCall({
        outcome: exhausted ? "retries-exhausted" : "non-transient",
        attempts,
        latencyMs: jetztMs() - startedAt,
        breakerState: breaker.state(),
        ...metricsExtra(callId),
      });
      if (exhausted) throw new LlmUnavailableError(LLM_UNAVAILABLE_REASON.RETRIES_EXHAUSTED, err);
      throw err;
    }
  }

  return { complete };
}

export function createSecondaryLlmClient({
  config,
  zweck,
  requestTimeoutMs,
  maxRetries,
  metrics,
}: {
  config: { llm: Omit<Clientgrenzen, "llmRequestTimeoutMs" | "llmMaxRetries"> };
  zweck: string;
  requestTimeoutMs: number;
  maxRetries: number;
  metrics: Metriken;
}): LlmClient {
  return createLlmClient({
    config: {
      llm: {
        llmRequestTimeoutMs: requestTimeoutMs,
        llmMaxRetries: maxRetries,
        llmBackoffMs: config.llm.llmBackoffMs,
        llmBreakerThreshold: config.llm.llmBreakerThreshold,
        llmBreakerWindowMs: config.llm.llmBreakerWindowMs,
        llmBreakerCooldownMs: config.llm.llmBreakerCooldownMs,
      },
    },
    zweck,
    metrics,
  });
}
