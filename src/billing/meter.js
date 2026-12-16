import {
  voiceMinutesUsedSince,
  planMinutesExceededImZustand as planMinutesExceeded,
} from "../store.js";
import { findPlan } from "../plans.ts";
import { resolvePeriodStartIso } from "./period.ts";
import { includedMinutesFor } from "./plan-caps.ts";

export function quotaView(
  s,
  { tenantId, planSlug, currentPeriodStart, currentPeriodEnd, periodCreditRevoked },
) {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) return null;
  const includedMinutes = includedMinutesFor({ plan, subscription: { periodCreditRevoked } }) ?? 0;
  const periodStartIso = resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd });
  const exhausted = planMinutesExceeded(s, tenantId, { includedMinutes, periodStartIso });
  const usedMinutes = periodStartIso ? voiceMinutesUsedSince(s, tenantId, periodStartIso) : 0;
  const remainingMinutes = exhausted ? 0 : Math.max(0, includedMinutes - usedMinutes);
  return { includedMinutes, usedMinutes, remainingMinutes, exhausted };
}

export function tenantQuotaView(store, tenantId) {
  const { planSlug, currentPeriodStart, currentPeriodEnd, periodCreditRevoked } =
    store.tenantSubscription(tenantId);
  return quotaView(store.load(), {
    tenantId,
    planSlug,
    currentPeriodStart,
    currentPeriodEnd,
    periodCreditRevoked,
  });
}

const FULL_PERCENT = 100;

export function planUsagePercent(quota) {
  if (!quota) return null;
  if (quota.exhausted) return FULL_PERCENT;
  return Math.floor((quota.usedMinutes / quota.includedMinutes) * FULL_PERCENT);
}
