import { findPlan, resolvePeriodStartIso } from "../begriffe/eingang.ts";
import type { MinutenJeTarif } from "../config.ts";
import type { Abo, RestminutenSpeicher } from "./restminuten-lesen.ts";
import { kontingentFuerTarif, mitZusatzminuten, restminuten } from "./restminuten.ts";

export type Kontingentspeicher = Pick<RestminutenSpeicher, "gebuchteSprachminuten" | "zusatzminuten">;

export interface Kontingentstand {
  includedMinutes: number;
  usedMinutes: number;
  remainingMinutes: number;
  exhausted: boolean;
}

interface Anzeigeeingabe extends Partial<Abo> {
  usedMinutes: number;
  zusatzminuten?: number;
  minutenJeTarif: MinutenJeTarif;
}

export function quotaView({
  usedMinutes,
  zusatzminuten = 0,
  planSlug,
  preisKennung,
  currentPeriodStart,
  currentPeriodEnd,
  minutenJeTarif,
}: Anzeigeeingabe): Kontingentstand | null {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) return null;
  const includedMinutes = mitZusatzminuten(kontingentFuerTarif(minutenJeTarif, planSlug, preisKennung), zusatzminuten) ?? 0;
  const periodStartIso = resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd });
  const remainingMinutes = periodStartIso
    ? restminuten({ kontingent: includedMinutes, gebuchteMinuten: usedMinutes, laufende: [], jetztMs: 0 })
    : 0;
  return { includedMinutes, usedMinutes: periodStartIso ? usedMinutes : 0, remainingMinutes, exhausted: remainingMinutes === 0 };
}

export async function tenantQuotaView(
  store: Kontingentspeicher,
  tenantId: string,
  { abo, minutenJeTarif }: { abo: Abo; minutenJeTarif: MinutenJeTarif },
): Promise<Kontingentstand | null> {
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

export function planUsagePercent(quota: Kontingentstand | null): number | null {
  if (!quota) return null;
  if (quota.exhausted) return FULL_PERCENT;
  return Math.floor((quota.usedMinutes / quota.includedMinutes) * FULL_PERCENT);
}
