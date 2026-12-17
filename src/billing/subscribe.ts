import { CATALOG_SLUGS } from "../plans.ts";
import { spracheVon } from "../i18n/sprache.ts";
import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";

interface Subscription {
  subscriptionId?: string | null | undefined;
  zustand?: string | null | undefined;
}

interface SubscriptionReader {
  tenantSubscription: (tenant: string) => Subscription;
}

interface SubscriptionClearer extends SubscriptionReader {
  setTenantSubscription: (tenant: string, patch: { subscriptionId: null }) => unknown;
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

export function hasActiveSubscription(store: SubscriptionReader, tenant: string): boolean {
  const { zustand, subscriptionId } = store.tenantSubscription(tenant);
  if (zustand === KUNDENZUSTAND.AKTIV || zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN) return true;
  if (zustand === KUNDENZUSTAND.BEENDET || zustand === KUNDENZUSTAND.OHNE_ABO) return false;
  return !!subscriptionId;
}

export function clearSubscriptionReference(store: SubscriptionClearer, tenant: string): void {
  if (!hasActiveSubscription(store, tenant)) return;
  store.setTenantSubscription(tenant, { subscriptionId: null });
}
