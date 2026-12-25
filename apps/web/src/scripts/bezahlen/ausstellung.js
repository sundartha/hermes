import { applyStaticTranslations } from "../../lib/i18n.js";

const RUHE_MS = 1800;
const HOERER = "hoerer";
const STUECKE = {
  [HOERER]: { schild: "buchen.stueckHoerer", aria: "buchen.ariaHoerer" },
  karte: { schild: "buchen.stueckKarte", aria: "buchen.ariaKarte", anlass: "#mittelAendern, #offenMittelAendern, #aboMittelNeu" },
  rolle: { schild: "buchen.stueckRolle", aria: "buchen.ariaRolle", anlass: "#aboRechnungen a" },
};

const schau = document.querySelector(".schau");
const bild = schau.querySelector(".exponat");
const schild = schau.querySelector(".etikett");
const neuesMittel = document.getElementById("aboMittelNeu");
const amRechner = matchMedia("(min-width: 1001px)");

let liegt = HOERER;
let uhr = null;

function lege(gewuenscht) {
  const name = amRechner.matches ? gewuenscht : HOERER;
  if (name === liegt) return;
  liegt = name;
  for (const stueck of bild.querySelectorAll("[data-stueck]")) stueck.classList.toggle("an", stueck.dataset.stueck === name);
  bild.dataset.i18nAttr = `aria-label:${STUECKE[name].aria}`;
  schild.dataset.i18n = STUECKE[name].schild;
  applyStaticTranslations(schau);
  starteBewegungNeu();
}

const erzwingeNeuesLayout = () => schau.getBoundingClientRect();

function starteBewegungNeu() {
  schau.classList.remove("wechsel");
  erzwingeNeuesLayout();
  schau.classList.add("wechsel");
}

const stueckZu = (element) => Object.keys(STUECKE).find((name) => STUECKE[name].anlass && element?.closest(STUECKE[name].anlass));

function kehreZurueck() {
  lege(stueckZu(document.activeElement) ?? (neuesMittel.hidden ? HOERER : "karte"));
}

function folge(element) {
  clearTimeout(uhr);
  const name = stueckZu(element);
  if (name) lege(name);
  else uhr = setTimeout(kehreZurueck, RUHE_MS);
}

const BERUEHRT_AUCH_OHNE_FOKUS_IN_SAFARI = ["focusin", "click"];
for (const art of BERUEHRT_AUCH_OHNE_FOKUS_IN_SAFARI) document.addEventListener(art, ({ target }) => folge(target));
document.addEventListener("focusout", ({ relatedTarget }) => folge(relatedTarget));
amRechner.addEventListener("change", kehreZurueck);
