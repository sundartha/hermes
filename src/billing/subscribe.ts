import { CATALOG_SLUGS } from "../begriffe/plans.ts";
import { spracheVon } from "../i18n/sprache.ts";
import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";

interface Subscription {
  subscriptionId?: string | null | undefined;
  zustand?: string | null | undefined;
}

interface SubscriptionReader {
  aboGelesen: (tenant: string) => Promise<{ abo: Subscription }>;
}

interface Config {
  billing: Record<"stripeStarterPriceId" | "stripeBusinessPriceId", string>;
}

export const PLAN_SLUGS = CATALOG_SLUGS;

const PLAN_PRICE_CONFIG_KEY: Readonly<
  Record<string, "stripeStarterPriceId" | "stripeBusinessPriceId">
> = Object.freeze({
  starter: "stripeStarterPriceId",
  business: "stripeBusinessPriceId",
});

export function priceIdForPlan(slug: string, config: Config): string | null {
  const key = PLAN_PRICE_CONFIG_KEY[slug];
  if (!key) return null;
  return config.billing[key] || null;
}

export function tarifZuPreis(config: Config): Record<string, string> {
  const tarife: Record<string, string> = {};
  for (const slug of PLAN_SLUGS) {
    const preis = priceIdForPlan(slug, config);
    if (preis) tarife[slug] = preis;
  }
  return tarife;
}

export type Seitensprache = "de" | "en";

export function seitenSprache(angabe: unknown): Seitensprache {
  return spracheVon(angabe) === "de" ? "de" : "en";
}

export function checkoutSessionIdempotencyKey({
  tenant,
  planSlug,
  priceId,
  customerId,
}: {
  tenant: string;
  planSlug: string;
  priceId: string;
  customerId: string;
}): string {
  return `subcs_${tenant}_${planSlug}_${priceId}_${customerId}`;
}

export async function hasActiveSubscription(store: SubscriptionReader, tenant: string): Promise<boolean> {
  const { zustand, subscriptionId } = (await store.aboGelesen(tenant)).abo;
  if (zustand === KUNDENZUSTAND.AKTIV || zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN) return true;
  if (zustand === KUNDENZUSTAND.BEENDET || zustand === KUNDENZUSTAND.OHNE_ABO) return false;
  return !!subscriptionId;
}
