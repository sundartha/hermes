import { lassAnnehmen } from "./annehmen.js";
import { lassAnrufen } from "./assistenten.js";

const DUNKEL_NACH_DEM_AUFLEGEN_MS = 700;

function imFensterVon(abschnitt) {
  let zuSehen = true;
  new IntersectionObserver((eintraege) => {
    zuSehen = eintraege.at(-1).isIntersecting;
  }).observe(abschnitt);
  return () => zuSehen;
}

export function lassKlingeln(fassung) {
  const ruhig = matchMedia("(prefers-reduced-motion: reduce)");
  const handy = fassung.querySelector(".hy");
  const wacheAuf = () => handy.classList.remove("aus");
  const zuSehen = imFensterVon(fassung.querySelector(".start"));
  const { rufeNaechsten } = lassAnrufen(fassung, { pausiert: () => !zuSehen() });

  fassung.querySelector("[data-anrufer]").addEventListener("animationstart", ({ animationName }) => {
    if (animationName === "ki-kommt" && !handy.classList.contains("im-gespraech")) wacheAuf();
  });
  ruhig.addEventListener("change", () => ruhig.matches && wacheAuf());

  lassAnnehmen(fassung.querySelector(".telefon"), {
    nachAuflegen() {
      if (ruhig.matches) return;
      handy.classList.add("aus");
      setTimeout(rufeNaechsten, DUNKEL_NACH_DEM_AUFLEGEN_MS);
    },
  });
}
