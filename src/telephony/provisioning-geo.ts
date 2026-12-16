import { config } from "../config.ts";
import { providerMicroCentsToBucketCents } from "../billing/cost-calibration.ts";
import { kauflandFuer } from "../store.js";
import { z } from "zod";

const kauflandVon = kauflandFuer;

const GEO_KONFIG = z.object({
  telephony: z.object({ telnyxConnectionId: z.string() }),
  billing: z.object({ providerCurrency: z.string(), providerToBucketRateMicro: z.number() }),
});

function geoKonfig(): z.infer<typeof GEO_KONFIG> {
  return GEO_KONFIG.parse(config);
}

const DEFAULT_PHONE_NUMBER_TYPE = "local";

interface CountrySearchEntry {
  connectionId?: string;
  phoneNumberType?: string;
}

export interface ProviderPrice {
  currency: string;
  upfrontMicroCents?: number;
  monthlyMicroCents?: number;
}

const COUNTRY_SEARCH_PARAMS: Readonly<Record<string, CountrySearchEntry>> = Object.freeze({
  AT: {},
  AU: {},
  CA: {},
  CH: {},
  ES: {},
  FR: {},
  GB: {},
  IE: {},
  IT: {},
  US: {},
});

export function searchParamsForCountry(
  country: string | null | undefined,
): { countryCode: string | undefined; connectionId: string; type: string } {
  const countryCode = kauflandVon(country);
  const entry = COUNTRY_SEARCH_PARAMS[countryCode];
  return {
    countryCode,
    connectionId: entry?.connectionId ?? geoKonfig().telephony.telnyxConnectionId,
    type: entry?.phoneNumberType ?? DEFAULT_PHONE_NUMBER_TYPE,
  };
}

function bucketCentsFromProviderPrice(price: ProviderPrice | null | undefined, providerMicroCents: number | undefined): number | null {
  if (!price) return null;
  if (price.currency !== geoKonfig().billing.providerCurrency) return null;
  if (providerMicroCents === undefined || !Number.isInteger(providerMicroCents)) return null;
  return providerMicroCentsToBucketCents(
    providerMicroCents,
    geoKonfig().billing.providerToBucketRateMicro,
  );
}

export function monthlyCostCentsForProviderPrice(price: ProviderPrice | null | undefined): number | null {
  return bucketCentsFromProviderPrice(price, price?.monthlyMicroCents);
}
