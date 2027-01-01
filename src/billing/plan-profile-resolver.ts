import { planProfileFor, type KundenAbo } from "../begriffe/eingang.ts";

export const PROFILE_SKIP = Object.freeze({
  NO_PLAN: "no_plan",
});

export async function resolveTierForTenant({
  store,
  tenant,
}: {
  store: { tenantSubscription: (tenant: string) => Promise<Pick<KundenAbo, "planSlug">> };
  tenant: string;
}): Promise<{ skip: string; tier?: undefined } | { tier: unknown; skip?: undefined }> {
  const slug = (await store.tenantSubscription(tenant)).planSlug;
  const tier: unknown = slug ? planProfileFor(slug) : null;
  if (!tier) return { skip: PROFILE_SKIP.NO_PLAN };
  return { tier };
}
