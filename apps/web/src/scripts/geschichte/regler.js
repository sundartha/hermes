const TASTENRICHTUNG = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1 };
const GANZ = 1000;
const RUNDUNG_PX = 2;
const STELLEN = 4;

export function lassDrehen(regler, geschichte) {
  const scrolleZu = (stelle) => scrollTo({ top: stelle, behavior: "instant" });

  regler.addEventListener("input", () => scrolleZu(geschichte.stelleBei(regler.valueAsNumber / GANZ)));
  regler.addEventListener("keydown", (ereignis) => {
    const richtung = TASTENRICHTUNG[ereignis.key];
    if (!richtung) return;
    ereignis.preventDefault();
    ereignis.stopPropagation();
    const voraus = geschichte.haltepunkte().filter((halt) => (halt - scrollY) * richtung > RUNDUNG_PX);
    if (voraus.length > 0) scrolleZu(voraus.at(richtung > 0 ? 0 : -1));
  });

  return ({ anteil, nacht, uhrzeit }) => {
    Object.assign(regler, { "value": Math.round(anteil * GANZ) });
    regler.style.setProperty("--anteil", anteil.toFixed(STELLEN));
    regler.toggleAttribute("data-nacht", nacht);
    if (regler.getAttribute("aria-valuetext") !== uhrzeit) regler.setAttribute("aria-valuetext", uhrzeit);
  };
}
