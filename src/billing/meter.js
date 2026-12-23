import { findPlan } from "../begriffe/plans.ts";
import { resolvePeriodStartIso } from "../begriffe/period.ts";
import { kontingentFuerTarif, restminuten } from "./restminuten.ts";

export function quotaView({ usedMinutes, planSlug, currentPeriodStart, currentPeriodEnd, minutenJeTarif }) {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) return null;
  const includedMinutes = kontingentFuerTarif(minutenJeTarif, planSlug) ?? 0;
  const periodStartIso = resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd });
  const remainingMinutes = periodStartIso
    ? restminuten({ kontingent: includedMinutes, gebuchteMinuten: usedMinutes, laufende: [], jetztMs: 0 })
    : 0;
  return { includedMinutes, usedMinutes: periodStartIso ? usedMinutes : 0, remainingMinutes, exhausted: remainingMinutes === 0 };
}

export async function tenantQuotaView(store, tenantId, minutenJeTarif) {
  const { planSlug, currentPeriodStart, currentPeriodEnd } = await store.tenantSubscription(tenantId);
  const periodStartIso = resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd });
  const usedMinutes = periodStartIso && planSlug ? await store.gebuchteSprachminuten(tenantId, periodStartIso) : 0;
  return quotaView({
    usedMinutes,
    planSlug,
    currentPeriodStart,
    currentPeriodEnd,
    minutenJeTarif,
  });
}

const FULL_PERCENT = 100;

export function planUsagePercent(quota) {
  if (!quota) return null;
  if (quota.exhausted) return FULL_PERCENT;
  return Math.floor((quota.usedMinutes / quota.includedMinutes) * FULL_PERCENT);
}
