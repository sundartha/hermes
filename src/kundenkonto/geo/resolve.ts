import { DEFAULT_COUNTRY, normCountry } from "../../begriffe/sprache-zeit.ts";

export { normCountry, tenantGeoForCountry, timezoneForCountry } from "../../begriffe/sprache-zeit.ts";

interface OnboardCountryEingabe {
  userCountry?: unknown;
  proposedCountry?: unknown;
  fallbackCountry?: string;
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
