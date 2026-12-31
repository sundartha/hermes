import { merkeSprache, spracheAus } from "../../lib/i18n.js";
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

export const gewaehlterGutschein = () => new URLSearchParams(location.search).get("gutschein")?.trim() || null;

export const auswahlMit = (gutschein) => ({ tarif: gewaehlterTarif().slug, ...(gutschein && { gutschein }) });

export function setzeAnmeldeVerweise() {
  const auswahl = new URLSearchParams(auswahlMit(gewaehlterGutschein()));
  for (const verweis of document.querySelectorAll("[data-anmelden]")) verweis.href = `/auth/login?${auswahl}`;
}

export function merkeGutschein(code) {
  const adresse = new URL(location.href);
  if (code) adresse.searchParams.set("gutschein", code);
  else adresse.searchParams.delete("gutschein");
  history.replaceState(history.state, "", adresse);
  setzeAnmeldeVerweise();
}

export function uebernimmSpracheAusDerAdresse() {
  const adresse = new URL(location.href);
  if (!adresse.searchParams.has("sprache")) return;
  const sprache = spracheAus(adresse.search);
  if (sprache) merkeSprache(sprache);
  adresse.searchParams.delete("sprache");
  history.replaceState(history.state, "", adresse);
}

export function zeichneTarif(plan) {
  document.getElementById("tarifName").textContent = plan.name;
  const gefuellt = talkTimeBars(plan);
  const alleBalken = document.querySelectorAll(".menge .balken i");
  alleBalken.forEach((balken, index) => balken.classList.toggle("aus", index >= gefuellt));
}
