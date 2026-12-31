import { faerbeUnterDemFuss } from "./startseite/fuss.js";

const LESEZEILE = "-30% 0px -69.9% 0px";
const inhalt = document.querySelector(".rt-inhalt");
const nebenDemText = matchMedia("(min-width: 560px)");

function zeigeInhalt() {
  inhalt.open = nebenDemText.matches;
}

function markiereGelesenes(eintraege) {
  for (const { isIntersecting, target } of eintraege) {
    inhalt.querySelector(`a[href="#${target.id}"]`).toggleAttribute("data-hier", isIntersecting);
  }
}

if (inhalt) {
  zeigeInhalt();
  nebenDemText.addEventListener("change", zeigeInhalt);
  const beobachter = new IntersectionObserver(markiereGelesenes, { rootMargin: LESEZEILE });
  document.querySelectorAll(".rt-blatt section").forEach((abschnitt) => beobachter.observe(abschnitt));
}

faerbeUnterDemFuss(document.querySelector("body > .fu"));
