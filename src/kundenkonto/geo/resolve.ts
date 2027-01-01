import { DEFAULT_COUNTRY, normCountry } from "../../begriffe/eingang.ts";

export { normCountry, tenantGeoForCountry, timezoneForCountry } from "../../begriffe/eingang.ts";

interface OnboardCountryEingabe {
  userCountry?: unknown;
  proposedCountry?: unknown;
  fallbackCountry?: string | undefined;
}

export function resolveOnboardCountry({
  userCountry,
  proposedCountry,
  fallbackCountry = "",
}: OnboardCountryEingabe = {}): string {
  return (
    normCountry(userCountry) ?? normCountry(proposedCountry) ?? (fallbackCountry || DEFAULT_COUNTRY)
  );
}
