export const PLAN_CATALOG = Object.freeze([
  Object.freeze({
    slug: "starter",
    name: "Starter",
    amountCents: 799,
    currency: "eur",
    cadence: "month",
    talkTimeRatio: 1,
    numberCount: 1,
    featured: false,
  }),
  Object.freeze({
    slug: "plus",
    name: "Plus",
    amountCents: 1499,
    currency: "eur",
    cadence: "month",
    talkTimeRatio: 2.5,
    numberCount: 1,
    featured: true,
  }),
  Object.freeze({
    slug: "business",
    name: "Pro",
    amountCents: 2799,
    currency: "eur",
    cadence: "month",
    talkTimeRatio: 5,
    numberCount: 1,
    featured: false,
  }),
]);

export const INCLUDED_MINUTES = Object.freeze({ starter: 20, plus: 50, business: 100 });

export const SETUP_FEE_CENTS = 200;

const CENTS_PER_MAJOR = 100;
const CURRENCY_SYMBOLS = Object.freeze({ eur: "€", usd: "$" });

export function formatPlanPrice(amountCents, currency, lang) {
  const sign = amountCents < 0 ? "-" : "";
  const cents = Math.abs(amountCents);
  const major = Math.floor(cents / CENTS_PER_MAJOR);
  const minor = String(cents % CENTS_PER_MAJOR).padStart(2, "0");
  if (currency === "eur" && lang !== "en") {
    return `${sign}${major},${minor}\u00a0€`;
  }
  return `${sign}${CURRENCY_SYMBOLS[currency] || ""}${major}.${minor}`;
}

export function findPlan(slug) {
  return PLAN_CATALOG.find((p) => p.slug === slug) ?? null;
}

const mostTalkTime = Math.max(...PLAN_CATALOG.map((plan) => plan.talkTimeRatio));
const TALK_TIME_BARS = 10;

export function formatTalkTimeRatio(plan, lang, reference = PLAN_CATALOG[0]) {
  const ratio = `${plan.talkTimeRatio / reference.talkTimeRatio}`;
  return lang === "en" ? ratio : ratio.replace(".", ",");
}

export const hasMoreTalkTime = (plan) => plan.talkTimeRatio > 1;

export const shareOfMostTalkTime = (plan) => plan.talkTimeRatio / mostTalkTime;

export function talkTimeBars(plan) {
  return Math.round(shareOfMostTalkTime(plan) * TALK_TIME_BARS);
}

export function planName(slug) {
  return findPlan(slug)?.name ?? "";
}
