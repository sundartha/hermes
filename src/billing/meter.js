import { voiceMinutesUsedSince } from "../store.js";
import { findPlan } from "../begriffe/plans.ts";
import { resolvePeriodStartIso } from "../begriffe/period.ts";
import { kontingentFuerTarif, restminuten } from "./restminuten.ts";

export function quotaView(s, { tenantId, planSlug, currentPeriodStart, currentPeriodEnd, minutenJeTarif }) {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) return null;
  const includedMinutes = kontingentFuerTarif(minutenJeTarif, planSlug) ?? 0;
  const periodStartIso = resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd });
  const usedMinutes = periodStartIso ? voiceMinutesUsedSince(s, tenantId, periodStartIso) : 0;
  const remainingMinutes = periodStartIso
    ? restminuten({ kontingent: includedMinutes, gebuchteMinuten: usedMinutes, laufende: [], jetztMs: 0 })
    : 0;
  return { includedMinutes, usedMinutes, remainingMinutes, exhausted: remainingMinutes === 0 };
}

export function tenantQuotaView(store, tenantId, minutenJeTarif) {
  const { planSlug, currentPeriodStart, currentPeriodEnd } = store.tenantSubscription(tenantId);
  return quotaView(store.load(), {
    tenantId,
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
