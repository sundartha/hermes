import { applyStaticTranslations } from "../../lib/i18n.js";
import { folgeBenutzung } from "./benutzung.js";

const HOERER = "hoerer";
const STUECKE = {
  [HOERER]: { schild: "buchen.stueckHoerer", aria: "buchen.ariaHoerer" },
  karte: { schild: "buchen.stueckKarte", aria: "buchen.ariaKarte", anlass: "#mittelAendern, #offenMittelAendern, #aboMittelNeu" },
  feder: { aria: "buchen.ariaFeder" },
  rolle: { schild: "buchen.stueckRolle", aria: "buchen.ariaRolle", anlass: "#aboRechnungen a" },
};

export const schau = document.querySelector(".schau");
const bild = schau.querySelector(".exponat");
const schild = schau.querySelector(".etikett");
const neuesMittel = document.getElementById("aboMittelNeu");
export const amRechner = matchMedia("(min-width: 1001px)");

let liegt = HOERER;

export function lege(gewuenscht) {
  const name = amRechner.matches ? gewuenscht : HOERER;
  if (name === liegt) return;
  liegt = name;
  for (const stueck of bild.querySelectorAll("[data-stueck]")) stueck.classList.toggle("an", stueck.dataset.stueck === name);
  bild.dataset.i18nAttr = `aria-label:${STUECKE[name].aria}`;
  if (STUECKE[name].schild) schild.dataset.i18n = STUECKE[name].schild;
  applyStaticTranslations(schau);
  starteBewegungNeu(schau);
}

const erzwingeNeuesLayout = (element) => element.getBoundingClientRect();

export function starteBewegungNeu(element) {
  element.classList.remove("wechsel");
  erzwingeNeuesLayout(element);
  element.classList.add("wechsel");
}

const stueckZu = (element) => Object.keys(STUECKE).find((name) => STUECKE[name].anlass && element?.closest(STUECKE[name].anlass));

function kehreZurueck() {
  lege(stueckZu(document.activeElement) ?? (neuesMittel.hidden ? HOERER : "karte"));
}

const anlaesse = Object.values(STUECKE).flatMap(({ anlass }) => anlass ?? []).join();
folgeBenutzung(anlaesse, { benutzt: (ziel) => lege(stueckZu(ziel)), ruhe: kehreZurueck });
amRechner.addEventListener("change", kehreZurueck);
const beimSchliessenDesNeuenMittels = new MutationObserver(kehreZurueck);
beimSchliessenDesNeuenMittels.observe(neuesMittel, { attributeFilter: ["hidden"] });
