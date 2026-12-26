import { lassAnnehmen } from "../annehmen.js";
import { ASSISTENT_EVENT, lassAnrufen } from "../assistenten.js";

const GLEIT_MS = 460;
const PAUSE_NACH_DEM_AUFLEGEN_MS = 1490;

const ruhig = window.matchMedia("(prefers-reduced-motion: reduce)");
const fassung = document.querySelector('[data-fassung="handy"]');
const handy = fassung.querySelector(".hy");
let imBild = false;

function summe({ erstWennDerNameSteht }) {
  handy.classList.toggle("wieder", erstWennDerNameSteht);
  handy.classList.remove("summt");
  handy.getBoundingClientRect();
  handy.classList.add("summt");
}

new IntersectionObserver((eintraege) => {
  imBild = eintraege.at(-1).isIntersecting;
}).observe(fassung.querySelector(".hs-sicht"));

fassung.addEventListener(ASSISTENT_EVENT, () => {
  if (!handy.classList.contains("aus")) summe({ erstWennDerNameSteht: true });
});
fassung.querySelector(".ki").addEventListener("animationstart", ({ animationName }) => {
  if (animationName !== "ki-kommt" || !handy.classList.contains("aus")) return;
  handy.classList.remove("aus");
  summe({ erstWennDerNameSteht: false });
});

ruhig.addEventListener("change", () => {
  if (ruhig.matches) handy.classList.remove("aus");
});

export const { rufeNaechsten, erstesKlingeln } = lassAnrufen(fassung, { pausiert: () => !imBild });

lassAnnehmen(fassung.querySelector(".hs-telefon"), {
  gleitMs: ruhig.matches ? 0 : GLEIT_MS,
  nachAuflegen() {
    if (ruhig.matches) return;
    handy.classList.add("aus", "wieder");
    fassung.querySelector(".hs .verbinden").classList.add("wink");
    setTimeout(rufeNaechsten, PAUSE_NACH_DEM_AUFLEGEN_MS);
  },
});
