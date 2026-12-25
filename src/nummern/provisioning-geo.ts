import { config } from "../config.ts";
import { providerMicroCentsToBucketCents } from "../begriffe/abrechnung.ts";
import { kaufzeileFuer } from "../begriffe/rufnummern.ts";
import { z } from "zod";

const GEO_KONFIG = z.object({
  telephony: z.object({ telnyxConnectionId: z.string() }),
  billing: z.object({ providerCurrency: z.string(), providerToBucketRateMicro: z.number() }),
});

function geoKonfig(): z.infer<typeof GEO_KONFIG> {
  return GEO_KONFIG.parse(config);
}

export interface ProviderPrice {
  currency: string;
  upfrontMicroCents?: number;
  monthlyMicroCents?: number;
}

export function searchParamsForCountry(
  country: string | null | undefined,
): { countryCode: string; connectionId: string; type: string; freigabe?: string } {
  const zeile = kaufzeileFuer(country);
  return {
    countryCode: zeile.land,
    connectionId: geoKonfig().telephony.telnyxConnectionId,
    type: zeile.nummernart,
    ...(zeile.freigabe && { freigabe: zeile.freigabe }),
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
