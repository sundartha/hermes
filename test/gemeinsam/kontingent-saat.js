const KONTINGENT_PLAN = "business";
const PERIODENBEGINN_2026_01_01_SEKUNDEN = Date.UTC(2026, 0, 1) / 1000;

export function kontingentSaat() {
  return {
    stripePlanSlug: KONTINGENT_PLAN,
    stripeCurrentPeriodStart: PERIODENBEGINN_2026_01_01_SEKUNDEN,
  };
}
