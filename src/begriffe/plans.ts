export const PLAN_CATALOG = Object.freeze([
  Object.freeze({
    slug: "starter",
    name: "Starter",
    amountCents: 999,
    currency: "eur",
    cadence: "month",
    includedMinutes: 30,
    numberCount: 1,
    featured: false,
  }),
  Object.freeze({
    slug: "plus",
    name: "Plus",
    amountCents: 1599,
    currency: "eur",
    cadence: "month",
    includedMinutes: 60,
    numberCount: 1,
    featured: true,
  }),
  Object.freeze({
    slug: "business",
    name: "Pro",
    amountCents: 2799,
    currency: "eur",
    cadence: "month",
    includedMinutes: 120,
    numberCount: 1,
    featured: false,
  }),
]);

export const EINRICHTUNG_RUFNUMMER = Object.freeze({ amountCents: 200 });

export const CATALOG_SLUGS: readonly string[] = Object.freeze(PLAN_CATALOG.map((plan) => plan.slug));

export function isKnownPlanSlug(slug: string): boolean {
  return CATALOG_SLUGS.includes(slug);
}

export function findPlan(slug: string): (typeof PLAN_CATALOG)[number] | null {
  return PLAN_CATALOG.find((plan) => plan.slug === slug) ?? null;
}

const stufeVon = (slug: string | null): number => CATALOG_SLUGS.findIndex((bekannt) => bekannt === slug);

export function istHoehererTarif(ziel: string | null, laufend: string | null): boolean {
  const stufe = stufeVon(laufend);
  return stufe >= 0 && stufeVon(ziel) > stufe;
}

const PAID_PLAN_PROFILE = Object.freeze({
  allowedNumbers: Object.freeze([]),
  allowedCountryCodes: Object.freeze([]),
  unrestricted: false,
  allowCalendar: false,
  allowConsult: true,
  allowBooking: false,
  maxCallsPerHour: null,
});

export const PLAN_PROFILE: Readonly<Record<string, typeof PAID_PLAN_PROFILE>> = Object.freeze({
  starter: PAID_PLAN_PROFILE,
  plus: PAID_PLAN_PROFILE,
  business: PAID_PLAN_PROFILE,
});

export function planProfileFor(slug: string): typeof PAID_PLAN_PROFILE | null {
  return PLAN_PROFILE[slug] ?? null;
}
