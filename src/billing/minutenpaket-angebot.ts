import { MINUTENPAKETE, type Minutenpaket } from "../begriffe/eingang.ts";
import { widerrufZustimmung } from "../i18n/eingang.ts";

export interface PaketKonfiguration {
  billing: Record<
    "stripeMinutesSmallPriceId" | "stripeMinutesMediumPriceId" | "stripeMinutesLargePriceId" | "stripePublishableKey",
    string
  >;
}

export function preisDesPakets(slug: Minutenpaket["slug"], { billing }: PaketKonfiguration): string {
  if (slug === "small") return billing.stripeMinutesSmallPriceId;
  return slug === "medium" ? billing.stripeMinutesMediumPriceId : billing.stripeMinutesLargePriceId;
}

export function paketeKaufbar(config: PaketKonfiguration): boolean {
  return config.billing.stripePublishableKey !== "" && MINUTENPAKETE.every(({ slug }) => preisDesPakets(slug, config) !== "");
}

export function minutenpaketAngebot(
  config: PaketKonfiguration,
  sprache: "de" | "en",
): { packs: readonly Minutenpaket[]; zustimmung: { text: string; fassung: string } } | null {
  return paketeKaufbar(config) ? { packs: MINUTENPAKETE, zustimmung: widerrufZustimmung(sprache) } : null;
}
