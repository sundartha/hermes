import { DEFAULT_GREETING } from "../i18n/eingang.ts";
import { defaultSettings, demoCalendar } from "../db/migrate.js";

export function emptyUsage() {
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

export { DEFAULT_GREETING, defaultSettings, demoCalendar };

