import { CATALOG_SLUGS, KUNDENZUSTAND, TENANT_STATUS, type GespeicherterKunde, type KundenAbo } from "../begriffe/eingang.ts";
import { spracheVon } from "../i18n/eingang.ts";
import { csvEnv } from "../utils/eingang.ts";

type Subscription = Pick<KundenAbo, "subscriptionId" | "zustand">;

interface SubscriptionReader {
  aboGelesen: (tenant: string) => Promise<{ abo: Subscription }>;
}

type PreisEinstellung = "stripeStarterPriceId" | "stripePlusPriceId" | "stripeBusinessPriceId";

interface Config {
  billing: Record<PreisEinstellung, string>;
}

export const PLAN_SLUGS = CATALOG_SLUGS;

const PLAN_PRICE_CONFIG_KEY: Readonly<Record<string, PreisEinstellung>> = Object.freeze({
  starter: "stripeStarterPriceId",
  plus: "stripePlusPriceId",
  business: "stripeBusinessPriceId",
});

function preiseDesTarifs(slug: string, config: Config): string[] {
  const key = PLAN_PRICE_CONFIG_KEY[slug];
  return key ? csvEnv(config.billing[key]) : [];
}

export function priceIdForPlan(slug: string, config: Config): string | null {
  return preiseDesTarifs(slug, config)[0] ?? null;
}

export function tarifZuPreis(config: Config): ReadonlyMap<string, string> {
  return new Map(PLAN_SLUGS.flatMap((slug) => preiseDesTarifs(slug, config).map((preis) => [preis, slug] as const)));
}

export type Seitensprache = "de" | "en";

export function seitenSprache(angabe: unknown): Seitensprache {
  return spracheVon(angabe) === "de" ? "de" : "en";
}

export function hatLaufendesAbo({ zustand, subscriptionId }: Subscription): boolean {
  if (zustand === KUNDENZUSTAND.AKTIV || zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN) return true;
  if (zustand === KUNDENZUSTAND.BEENDET || zustand === KUNDENZUSTAND.OHNE_ABO) return false;
  return !!subscriptionId;
}

export async function hasActiveSubscription(store: SubscriptionReader, tenant: string): Promise<boolean> {
  return hatLaufendesAbo((await store.aboGelesen(tenant)).abo);
}

export interface TarifLesung {
  abo: Subscription;
  felder?: Partial<Pick<GespeicherterKunde, "status">>;
}

export function tarifFehlt({ abo, felder }: TarifLesung): boolean {
  return felder?.status === TENANT_STATUS.SUSPENDED && !hatLaufendesAbo(abo);
}
