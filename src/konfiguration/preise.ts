import { jetztDatum } from "../utils/eingang.ts";
import type { ModellPreis, ModellRaten } from "../begriffe/eingang.ts";

interface Staffel extends ModellPreis {
  validFrom: string;
  asOf: string;
  source: string;
}
interface AktiveStaffel extends Staffel {
  nextValidFrom: string | null;
}
export interface PreisAusEinstellung extends ModellRaten {
  validFrom: null;
  nextValidFrom: null;
  asOf: null;
  source: string;
}

export const FX_MICRO_PER_UNIT = 1_000_000;

export const EXCHANGE_RATE_DEFAULTS = Object.freeze({
  usdToEur: 0.92,
});

export const MINUTENFAKTOR_SAETZE = Object.freeze({
  kiKosten: { mikroUsdJeMinute: 80_000, asOf: "2026-12-27", source: "vier gemessene Anrufe, #9912" },
  erloes: { mikroUsdJeMinute: 150_000, asOf: "2026-12-28", source: "Nettoerlös je Paketminute aus beiden Tarifen, #9912" },
});

const ANTHROPIC_PRICING_SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing.md";
const DEEPSEEK_PRICING_SOURCE = "https://api-docs.deepseek.com/quick_start/pricing";

export const MODEL_PRICE_SCHEDULES: Readonly<Record<string, readonly Staffel[]>> = Object.freeze({
  "claude-haiku-4-5": [
    {
      validFrom: "2026-08-08",
      inPerMTok: 1.0,
      cacheWritePerMTok: 1.25,
      cacheReadPerMTok: 0.1,
      outPerMTok: 5.0,
      asOf: "2026-08-08",
      source: ANTHROPIC_PRICING_SOURCE,
    },
  ],
  "claude-haiku-5-5": [
    {
      validFrom: "2026-08-08",
      inPerMTok: 0.1,
      cacheWritePerMTok: 0.125,
      cacheReadPerMTok: 0.01,
      outPerMTok: 0.5,
      langerPrompt: {
        ueberTokens: 100_000,
        inPerMTok: 0.5,
        cacheWritePerMTok: 0.625,
        cacheReadPerMTok: 0.05,
        outPerMTok: 2.5,
      },
      asOf: "2026-12-26",
      source: ANTHROPIC_PRICING_SOURCE,
    },
  ],
  "claude-sonnet-5": [
    {
      validFrom: "2026-08-08",
      inPerMTok: 2.0,
      cacheWritePerMTok: 2.5,
      cacheReadPerMTok: 0.2,
      outPerMTok: 10.0,
      asOf: "2026-08-08",
      source: ANTHROPIC_PRICING_SOURCE,
    },
    {
      validFrom: "2026-09-01",
      inPerMTok: 3.0,
      cacheWritePerMTok: 3.75,
      cacheReadPerMTok: 0.3,
      outPerMTok: 15.0,
      asOf: "2026-08-08",
      source: ANTHROPIC_PRICING_SOURCE,
    },
  ],
  "deepseek-v4-pro": [
    {
      validFrom: "2026-08-07",
      inPerMTok: 0.435,
      cacheWritePerMTok: 0.435,
      cacheReadPerMTok: 0.003625,
      outPerMTok: 0.87,
      asOf: "2026-08-07",
      source: DEEPSEEK_PRICING_SOURCE,
    },
  ],
});

const ISO_DATE_LENGTH = 10;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function todayIsoDate(): string {
  return jetztDatum().toISOString().slice(0, ISO_DATE_LENGTH);
}

export function preisAusEinstellung(einstellung: string, eingabe: number, ausgabe: number): PreisAusEinstellung {
  return {
    inPerMTok: eingabe,
    cacheWritePerMTok: eingabe,
    cacheReadPerMTok: eingabe,
    outPerMTok: ausgabe,
    validFrom: null,
    nextValidFrom: null,
    asOf: null,
    source: einstellung,
  };
}

function assertRaten(staffel: string, raten: ModellRaten, rateFields: readonly (keyof ModellRaten)[]): void {
  for (const field of rateFields) {
    const rate = raten[field];
    if (!Number.isFinite(rate) || rate < 0)
      throw new Error(
        `modelPricesUsd: Staffel ${staffel} hat keine gueltige Rate ` +
          `${field} (${String(rate)}) - vier Raten sind Pflicht`,
      );
  }
}

function assertScheduleEntry(
  modelId: string,
  entry: Staffel | null | undefined,
  rateFields: readonly (keyof ModellRaten)[],
): void {
  if (entry === null || entry === undefined || !ISO_DATE_PATTERN.test(entry.validFrom))
    throw new Error(`modelPricesUsd: Staffel '${modelId}' ohne gueltiges validFrom (YYYY-MM-DD)`);
  const staffel = `'${modelId}' ab ${entry.validFrom}`;
  assertRaten(staffel, entry, rateFields);
  if (entry.langerPrompt === undefined) return;
  const { ueberTokens } = entry.langerPrompt;
  if (!Number.isSafeInteger(ueberTokens) || ueberTokens <= 0)
    throw new Error(`modelPricesUsd: Staffel ${staffel} hat keine gueltige Schwelle ueberTokens (${String(ueberTokens)})`);
  assertRaten(`${staffel} (langer Prompt)`, entry.langerPrompt, rateFields);
}

function activeSchedule(entries: readonly Staffel[], todayIso: string): Staffel | null {
  return entries
    .filter((entry) => entry.validFrom <= todayIso)
    .reduce<Staffel | null>((latest, entry) => (latest === null || entry.validFrom > latest.validFrom ? entry : latest), null);
}

function nextValidFrom(entries: readonly Staffel[], todayIso: string): string | null {
  const future = entries.filter((entry) => entry.validFrom > todayIso).map((entry) => entry.validFrom);
  return future.length ? future.reduce((min, date) => (date < min ? date : min)) : null;
}

function resolveModelPricesMit(
  rateFields: readonly (keyof ModellRaten)[],
  schedules: Readonly<Record<string, readonly Staffel[]>>,
  todayIso: string,
): Record<string, AktiveStaffel> {
  const modelIds = Object.keys(schedules);
  if (!modelIds.length)
    throw new Error(
      "modelPricesUsd: keine Preisstaffel hinterlegt - keine Preisquelle fuer den Budget-Guard (Regel 1)",
    );
  const resolved: Record<string, AktiveStaffel> = {};
  for (const [modelId, entries] of Object.entries(schedules)) {
    for (const entry of entries) assertScheduleEntry(modelId, entry, rateFields);
    const active = activeSchedule(entries, todayIso);
    if (!active)
      throw new Error(
        `modelPricesUsd: Modell '${modelId}' hat am ${todayIso} keine gueltige Preisstaffel ` +
          "(kein validFrom liegt in der Vergangenheit)",
      );
    resolved[modelId] = { ...active, nextValidFrom: nextValidFrom(entries, todayIso) };
  }
  return resolved;
}

export function preiseMit(rateFields: readonly (keyof ModellRaten)[]): {
  resolveModelPrices: (
    schedules: Readonly<Record<string, readonly Staffel[]>>,
    todayIso: string,
  ) => Record<string, AktiveStaffel>;
} {
  return {
    resolveModelPrices: (schedules, todayIso) => resolveModelPricesMit(rateFields, schedules, todayIso),
  };
}
