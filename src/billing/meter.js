import { findPlan, resolvePeriodStartIso } from "../begriffe/eingang.ts";
import { kontingentFuerTarif, mitZusatzminuten, restminuten } from "./restminuten.ts";

export function quotaView({ usedMinutes, zusatzminuten = 0, planSlug, preisKennung, currentPeriodStart, currentPeriodEnd, minutenJeTarif }) {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) return null;
  const includedMinutes = mitZusatzminuten(kontingentFuerTarif(minutenJeTarif, planSlug, preisKennung), zusatzminuten) ?? 0;
  const periodStartIso = resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd });
  const remainingMinutes = periodStartIso
    ? restminuten({ kontingent: includedMinutes, gebuchteMinuten: usedMinutes, laufende: [], jetztMs: 0 })
    : 0;
  return { includedMinutes, usedMinutes: periodStartIso ? usedMinutes : 0, remainingMinutes, exhausted: remainingMinutes === 0 };
}

export async function tenantQuotaView(store, tenantId, { abo, minutenJeTarif }) {
  const { planSlug, preisKennung, currentPeriodStart, currentPeriodEnd } = abo;
  const periodStartIso = resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd });
  const mitTarif = periodStartIso && planSlug;
  const usedMinutes = mitTarif ? await store.gebuchteSprachminuten(tenantId, periodStartIso) : 0;
  const zusatzminuten = mitTarif ? await store.zusatzminuten(tenantId, periodStartIso) : 0;
  return quotaView({
    usedMinutes,
    zusatzminuten,
    planSlug,
    preisKennung,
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
