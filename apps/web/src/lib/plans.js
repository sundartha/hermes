export const PLAN_CATALOG = Object.freeze([
  Object.freeze({
    slug: "starter",
    name: "Starter",
    amountCents: 799,
    currency: "eur",
    cadence: "month",
    includedMinutes: 20,
    numberCount: 1,
    featured: false,
  }),
  Object.freeze({
    slug: "plus",
    name: "Plus",
    amountCents: 1499,
    currency: "eur",
    cadence: "month",
    includedMinutes: 50,
    numberCount: 1,
    featured: true,
  }),
  Object.freeze({
    slug: "business",
    name: "Pro",
    amountCents: 2799,
    currency: "eur",
    cadence: "month",
    includedMinutes: 100,
    numberCount: 1,
    featured: false,
  }),
]);

export const SETUP_FEE_CENTS = 200;

const CENTS_PER_MAJOR = 100;
const CURRENCY_SYMBOLS = Object.freeze({ eur: "€", usd: "$" });

export function formatPlanPrice(amountCents, currency, lang) {
  const sign = amountCents < 0 ? "-" : "";
  const cents = Math.abs(amountCents);
  const major = Math.floor(cents / CENTS_PER_MAJOR);
  const minor = String(cents % CENTS_PER_MAJOR).padStart(2, "0");
  if (currency === "eur" && lang !== "en") {
    return `${sign}${major},${minor} €`;
  }
  return `${sign}${CURRENCY_SYMBOLS[currency] || ""}${major}.${minor}`;
}

export function findPlan(slug) {
  return PLAN_CATALOG.find((p) => p.slug === slug) ?? null;
}

const smallestMinutes = Math.min(...PLAN_CATALOG.map((plan) => plan.includedMinutes));

export function talkTimeBars(plan) {
  return Math.round(plan.includedMinutes / smallestMinutes);
}

export function planName(slug) {
  return findPlan(slug)?.name ?? "";
}
