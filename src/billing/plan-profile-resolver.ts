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
}): Promise<{ skip: (typeof PROFILE_SKIP)["NO_PLAN"]; tier?: undefined } | { tier: NonNullable<ReturnType<typeof planProfileFor>>; skip?: undefined }> {
  const slug = (await store.tenantSubscription(tenant)).planSlug;
  const tier = slug ? planProfileFor(slug) : null;
  if (!tier) return { skip: PROFILE_SKIP.NO_PLAN };
  return { tier };
}
