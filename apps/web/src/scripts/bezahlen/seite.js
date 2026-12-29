import { PLAN_CATALOG, talkTimeBars } from "../../lib/plans.js";

export function zeigeAnsicht(name) {
  for (const block of document.querySelectorAll("[data-ansicht]")) {
    const ansichten = block.dataset.ansicht.split(" ");
    block.hidden = !ansichten.includes(name);
  }
}

export function gewaehlterTarif() {
  const slug = new URLSearchParams(location.search).get("tarif");
  const finde = (gesucht) => PLAN_CATALOG.find((plan) => plan.slug === gesucht);
  return finde(slug) ?? PLAN_CATALOG.find((plan) => plan.featured);
}

export const anmeldeAdresse = (plan) => `/auth/login?tarif=${plan.slug}`;

export function zeichneTarif(plan) {
  document.getElementById("tarifName").textContent = plan.name;
  const gefuellt = talkTimeBars(plan);
  const alleBalken = document.querySelectorAll(".menge .balken i");
  alleBalken.forEach((balken, index) => balken.classList.toggle("aus", index >= gefuellt));
}
