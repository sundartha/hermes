import { z } from "zod";

import { type ErhobeneAngaben, erhobeneAngabe } from "./anbieter-gespraech.ts";

export const DEFAULT_COUNTRY = "DE";

export const DEFAULT_TIMEZONE = "Europe/Berlin";

export const TIMEZONE_FOR_COUNTRY = Object.freeze<Record<string, string>>({
  DE: "Europe/Berlin",
  AT: "Europe/Vienna",
  CH: "Europe/Zurich",
  FR: "Europe/Paris",
  GB: "Europe/London",
  IE: "Europe/Dublin",
  US: "America/New_York",
  CA: "America/Toronto",
});

export interface BestaetigteZeitzone {
  calleeConfirmedTimezone: string | null;
  calleeConfirmedTimezoneOrigin: string | null;
  calleeConfirmedTimezoneAt: string | null;
}

export const BESTAETIGTE_ZEITZONE_ZEILE = z.object({
  callee_confirmed_timezone: z.string().nullable(),
  callee_confirmed_timezone_origin: z.string().nullable(),
  callee_confirmed_timezone_at: z.string().nullable(),
});

export const BESTAETIGTE_ZEITZONE_SPALTEN = BESTAETIGTE_ZEITZONE_ZEILE.keyof().options;

export function bestaetigteZeitzone(zeile: z.infer<typeof BESTAETIGTE_ZEITZONE_ZEILE>): BestaetigteZeitzone {
  return {
    calleeConfirmedTimezone: zeile.callee_confirmed_timezone,
    calleeConfirmedTimezoneOrigin: zeile.callee_confirmed_timezone_origin,
    calleeConfirmedTimezoneAt: zeile.callee_confirmed_timezone_at,
  };
}

export const OHNE_BESTAETIGTE_ZEITZONE: BestaetigteZeitzone = Object.freeze({
  calleeConfirmedTimezone: null,
  calleeConfirmedTimezoneOrigin: null,
  calleeConfirmedTimezoneAt: null,
});

export function bestaetigteZeitzoneWerte(anruf: BestaetigteZeitzone): (string | null)[] {
  return [anruf.calleeConfirmedTimezone, anruf.calleeConfirmedTimezoneOrigin, anruf.calleeConfirmedTimezoneAt];
}

export const BESTAETIGTE_ZEITZONE_PAARE: readonly (readonly [spalte: string, eigenschaft: keyof BestaetigteZeitzone])[] = [
  ["callee_confirmed_timezone", "calleeConfirmedTimezone"],
  ["callee_confirmed_timezone_origin", "calleeConfirmedTimezoneOrigin"],
  ["callee_confirmed_timezone_at", "calleeConfirmedTimezoneAt"],
];

export interface GemeldeteZeitzone {
  timezone: string;
  origin: string;
  confirmedAt: string;
}

export function gemeldeteZeitzoneAus(angaben: ErhobeneAngaben, confirmedAt: string): GemeldeteZeitzone | null {
  const timezone = erhobeneAngabe(angaben, "confirmed_timezone");
  return timezone ? { timezone, origin: "elevenlabs_data_collection", confirmedAt } : null;
}

export function bestaetigteZeitzoneAus({ timezone, origin, confirmedAt }: GemeldeteZeitzone): BestaetigteZeitzone {
  return { calleeConfirmedTimezone: timezone, calleeConfirmedTimezoneOrigin: origin, calleeConfirmedTimezoneAt: confirmedAt };
}

export interface Ortszeit {
  timezone: string | null;
}

export interface Standort extends Ortszeit {
  country: string | null;
}

export function resolveTimezone(timezone: unknown): string {
  if (typeof timezone !== "string" || !timezone.trim()) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return timezone;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

export function normCountry(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cc = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(cc) ? cc : null;
}

export function timezoneForCountry(country: unknown): string {
  return TIMEZONE_FOR_COUNTRY[String(country).toUpperCase()] ?? DEFAULT_TIMEZONE;
}

export function tenantGeoForCountry(country: string): { country: string; timezone: string } {
  return { country, timezone: timezoneForCountry(country) };
}
