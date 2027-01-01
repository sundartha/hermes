import { ALL_GREETING_TEMPLATES } from "../i18n/eingang.ts";

export const SELF_SERVICE_FREE_FIELDS = ["agentName", "agentStyle"];

export const SELF_SERVICE_RESTRICT_ONLY_FIELDS = ["allowPersonalData", "allowBankData"];

export const SELF_SERVICE_LOCKED_FIELDS = ["country"];

export function lockedSelfServiceKeys(patch: object | null | undefined): string[] {
  return Object.keys(patch ?? {}).filter((k) => SELF_SERVICE_LOCKED_FIELDS.includes(k));
}

export function selfServicePatch(
  patch: object | null | undefined,
  current: Readonly<Record<string, unknown>>,
): { clean: Record<string, unknown>; rejected: string[] } {
  const clean: Record<string, unknown> = {};
  const rejected: string[] = [];
  for (const [key, value] of Object.entries<unknown>({ ...patch })) {
    if (SELF_SERVICE_FREE_FIELDS.includes(key)) {
      clean[key] = value;
    } else if (key === "greeting") {
      if (ALL_GREETING_TEMPLATES.some((vorlage) => vorlage === value)) clean[key] = value;
      else rejected.push(key);
    } else if (SELF_SERVICE_RESTRICT_ONLY_FIELDS.includes(key)) {
      if (value === false) clean[key] = value;
      else if (current[key] !== true || value !== true) rejected.push(key);
    } else {
      rejected.push(key);
    }
  }
  return { clean, rejected };
}
