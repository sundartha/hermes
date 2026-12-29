import { PLAN_CATALOG } from "./plans.js";

const PERCENT = 100;
const perMinute = ({ amountCents, minutes }) => amountCents / minutes;

export function packOffers(packs) {
  const smallest = packs[0];
  const largest = packs.at(-1);
  return packs.map((pack) => ({
    ...pack,
    centsPerMinute: Math.round(perMinute(pack)),
    savedPercent: Math.max(0, Math.floor((1 - perMinute(pack) / perMinute(smallest)) * PERCENT)),
    shareOfLargest: pack.minutes / largest.minutes,
  }));
}

export function nextPlan(slug) {
  const position = PLAN_CATALOG.findIndex((plan) => plan.slug === slug);
  return position < 0 ? null : (PLAN_CATALOG[position + 1] ?? null);
}
