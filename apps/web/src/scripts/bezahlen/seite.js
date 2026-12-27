import { PLAN_CATALOG } from "../../lib/plans.js";

const STANDARD_TARIF = "business";

export function zeigeAnsicht(name) {
  for (const block of document.querySelectorAll("[data-ansicht]")) {
    const ansichten = block.dataset.ansicht.split(" ");
    block.hidden = !ansichten.includes(name);
  }
}

export function gewaehlterTarif() {
  const slug = new URLSearchParams(location.search).get("tarif");
  const finde = (gesucht) => PLAN_CATALOG.find((plan) => plan.slug === gesucht);
  return finde(slug) ?? finde(STANDARD_TARIF);
}

export const anmeldeAdresse = (plan) => `/auth/login?tarif=${plan.slug}`;

export function zeichneTarif(plan) {
  document.getElementById("tarifName").textContent = plan?.name ?? "";
  const kleinste = Math.min(...PLAN_CATALOG.map((eintrag) => eintrag.includedMinutes));
  const gefuellt = plan ? plan.includedMinutes / kleinste : 0;
  document.getElementById("mengeBalken")?.toggleAttribute("hidden", !plan);
  const alleBalken = document.querySelectorAll("#mengeBalken i");
  alleBalken.forEach((balken, index) => balken.classList.toggle("aus", index >= gefuellt));
}
