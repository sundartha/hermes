import {
  CENTS_PER_EUR,
  isBookableCents,
  MICRO_CENTS_PER_CENT,
  MODEL_PRICE_RATE_FIELDS,
  type ModellPreis,
  type ModellRaten,
  ratenFuerPrompt,
  TOKENS_PER_M_TOK,
  USAGE_CORRUPT_REASON,
  USAGE_EVENT_KIND,
} from "../begriffe/eingang.ts";
import { jetztDatum, yearMonthKey } from "../utils/eingang.ts";
import { newIdImZustand } from "../store/eingang.js";
import type { Nutzungsereignis } from "./nutzungsereignis-ablage.ts";

interface Eingabetokens {
  inputUncachedTokens: number;
  inputCacheWriteTokens: number;
  inputCacheReadTokens: number;
}

export interface Tokens extends Eingabetokens {
  outputTokens: number;
  model: string;
}

export interface Preise {
  modelPricesUsd: Record<string, ModellPreis>;
  usdToEur: number;
}

export interface Nutzung {
  inputTokens: number;
  outputTokens: number;
  calls: number;
  ttsCharacters: number;
  costCents: number;
  costMicroCentsRem: number;
  spendMonthKey: string | null;
  spendMonthCostCents: number;
}

export type NeuesEreignis = Pick<Nutzungsereignis, "tenantId" | "kind" | "quantity" | "costCents"> &
  Partial<Pick<Nutzungsereignis, "id" | "callId" | "numberId" | "costMicroCents" | "occurredAt">>;

export function emptyUsage(): Nutzung {
  return {
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    costMicroCentsRem: 0,
    ttsCharacters: 0,
    calls: 0,
    spendMonthKey: null,
    spendMonthCostCents: 0,
  };
}

export function inputTokensOf(tokens: Eingabetokens): number {
  return tokens.inputUncachedTokens + tokens.inputCacheWriteTokens + tokens.inputCacheReadTokens;
}

export function baueUsageEvent({
  id,
  tenantId,
  callId = null,
  numberId = null,
  kind,
  quantity,
  costCents,
  costMicroCents = null,
  occurredAt = jetztDatum().toISOString(),
}: NeuesEreignis): Nutzungsereignis {
  if (!Object.values<string>(USAGE_EVENT_KIND).includes(kind)) throw new Error(`recordUsageEvent: unbekanntes kind '${kind}'`);
  return {
    id: id ?? newIdImZustand("ue"),
    tenantId,
    callId,
    numberId,
    kind,
    quantity,
    costCents,
    costMicroCents,
    occurredAt,
    stripeMeterSent: false,
  };
}

function worstCasePrice(prices: Preise["modelPricesUsd"], promptTokens: number): ModellRaten {
  const rates = Object.values(prices).map((price) => ratenFuerPrompt(price, promptTokens));
  if (!rates.length) throw new Error("modelPricesUsd ist leer - keine Preisquelle fuer den Budget-Guard (Regel 1)");
  const worst: ModellRaten = { inPerMTok: 0, cacheWritePerMTok: 0, cacheReadPerMTok: 0, outPerMTok: 0 };
  for (const field of MODEL_PRICE_RATE_FIELDS)
    worst[field] = rates.reduce((max, price) => (price[field] > max ? price[field] : max), 0);
  return worst;
}

function priceForModel(model: string, prices: Preise["modelPricesUsd"], promptTokens: number): ModellRaten {
  const price = Object.hasOwn(prices, model) ? prices[model] : undefined;
  return price ? ratenFuerPrompt(price, promptTokens) : worstCasePrice(prices, promptTokens);
}

function tokenCostUsd(tokens: Tokens, cfg: Preise): number {
  const price = priceForModel(tokens.model, cfg.modelPricesUsd, inputTokensOf(tokens));
  return (
    (tokens.inputUncachedTokens / TOKENS_PER_M_TOK) * price.inPerMTok +
    (tokens.inputCacheWriteTokens / TOKENS_PER_M_TOK) * price.cacheWritePerMTok +
    (tokens.inputCacheReadTokens / TOKENS_PER_M_TOK) * price.cacheReadPerMTok +
    (tokens.outputTokens / TOKENS_PER_M_TOK) * price.outPerMTok
  );
}

export function aiCostCents(tokens: Tokens, cfg: Preise): number {
  return Math.round(tokenCostUsd(tokens, cfg) * cfg.usdToEur * CENTS_PER_EUR);
}

export function tokenCostMicroCents(tokens: Tokens, cfg: Preise): number {
  return Math.round(tokenCostUsd(tokens, cfg) * cfg.usdToEur * CENTS_PER_EUR * MICRO_CENTS_PER_CENT);
}

export function discardCorruptWrite(kante: string, wert: number): void {
  console.error(`[usage] grund=${USAGE_CORRUPT_REASON} verworfen kante=${kante} wert=${String(wert)}`);
}

export function turnIncrementsBookable(tokens: Tokens, microInc: number): boolean {
  return (
    isBookableCents(tokens.inputUncachedTokens) &&
    isBookableCents(tokens.inputCacheWriteTokens) &&
    isBookableCents(tokens.inputCacheReadTokens) &&
    isBookableCents(tokens.outputTokens) &&
    isBookableCents(microInc)
  );
}

export function spendMonthKeyOf(nowIso: string): string | null {
  const at = new Date(nowIso);
  return Number.isNaN(at.getTime()) ? null : yearMonthKey(at);
}
