import { PLAN_CATALOG } from "../../lib/plans.js";

const STANDARD_TARIF = "business";

export function zeigeAnsicht(name) {
  for (const block of document.querySelectorAll("[data-ansicht]")) block.hidden = block.dataset.ansicht !== name;
}

export function gewaehlterTarif() {
  const slug = new URLSearchParams(location.search).get("tarif");
  const finde = (gesucht) => PLAN_CATALOG.find((plan) => plan.slug === gesucht);
  return finde(slug) ?? finde(STANDARD_TARIF);
}
