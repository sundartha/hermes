import { applyStaticTranslations } from "../../lib/i18n.js";

const BESCHREIBUNG = { hoerer: "buchen.ariaHoerer", karte: "buchen.ariaKarte", feder: "buchen.ariaFeder" };

export const schau = document.querySelector(".schau");
const bild = schau.querySelector(".exponat");

let liegt = "hoerer";

export function lege(name) {
  if (name === liegt) return;
  liegt = name;
  for (const stueck of bild.querySelectorAll("[data-stueck]")) stueck.classList.toggle("an", stueck.dataset.stueck === name);
  bild.dataset.i18nAttr = `aria-label:${BESCHREIBUNG[name]}`;
  applyStaticTranslations(schau);
  starteBewegungNeu(schau);
}

const erzwingeNeuesLayout = (element) => element.getBoundingClientRect();

export function starteBewegungNeu(element) {
  element.classList.remove("wechsel");
  erzwingeNeuesLayout(element);
  element.classList.add("wechsel");
}
