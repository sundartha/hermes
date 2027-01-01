import { activeLlmAnbieter, activeLlmErrors, createLlmProvider, modellErgebnis } from "./anbieter.ts";
import { beginneMessung, ERGEBNIS, jetztMs, stelleWecker } from "../../utils/eingang.ts";

const BACKOFF_FACTOR = 2;

const LLM_UNAVAILABLE_REASON = Object.freeze({
  CIRCUIT_OPEN: "circuit-open",
  RETRIES_EXHAUSTED: "retries-exhausted",
});

export class LlmUnavailableError extends Error {
  reason;
  ursache;

  constructor(reason, ursache) {
    super(`LLM nicht verfuegbar: ${reason}`);
    this.name = "LlmUnavailableError";
    this.reason = reason;
    this.ursache = ursache;
  }
}

export function attemptReachedProvider(err) {
  return err instanceof LlmUnavailableError && err.reason !== LLM_UNAVAILABLE_REASON.CIRCUIT_OPEN;
}

export const istSchutzschaltungOffen = (err) =>
  err instanceof LlmUnavailableError && err.reason === LLM_UNAVAILABLE_REASON.CIRCUIT_OPEN;

export const isFristAblauf = (err) =>
  activeLlmErrors().isTimeout(err instanceof LlmUnavailableError ? (err.ursache ?? err) : err);

function backoffDelay({ baseMs, attempt, random }) {
  const exp = baseMs * BACKOFF_FACTOR ** attempt;
  return Math.floor(random() * exp);
}

function makeBreaker({ threshold, windowMs, cooldownMs }, now) {
  let failures = [];
  let state = "closed";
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

function makeClientBreaker({ llmBreakerThreshold, llmBreakerWindowMs, llmBreakerCooldownMs }) {
  return makeBreaker(
    {
      threshold: llmBreakerThreshold,
      windowMs: llmBreakerWindowMs,
      cooldownMs: llmBreakerCooldownMs,
    },
    jetztMs,
  );
}

async function withRetry(fn, { max, baseMs, retryable, sleep, random }, breaker) {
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

const noopMetrics = { llmCall: () => undefined };
const defaultSleep = (ms) => new Promise((resolve) => stelleWecker(resolve, ms));

function metricsExtra(callId, usage) {
  const extra = {};
  if (callId !== undefined) extra.callId = callId;
  if (usage?.inputUncachedTokens) extra.input_tokens = usage.inputUncachedTokens;
  if (usage?.inputCacheWriteTokens) extra.cache_creation_input_tokens = usage.inputCacheWriteTokens;
  if (usage?.inputCacheReadTokens) extra.cache_read_input_tokens = usage.inputCacheReadTokens;
  if (usage?.outputTokens) extra.output_tokens = usage.outputTokens;
  return extra;
}

async function gemessenerVersuch(provider, { messpunkt, params }) {
  const beende = beginneMessung(messpunkt);
  let turn;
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
}) {
  const provider = createLlmProvider({
    requestTimeoutMs: config.llm.llmRequestTimeoutMs,
    ...(messagesCreate && { messagesCreate }),
  });
  const messpunkt = { anbieter: activeLlmAnbieter(), vorgang: zweck };
  const providerIsTransient = (err) => provider.errors.isTransient(err);
  const breaker = makeClientBreaker(config.llm);
  async function complete(anfrage) {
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

export function createSecondaryLlmClient({ config, zweck, requestTimeoutMs, maxRetries, metrics }) {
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
