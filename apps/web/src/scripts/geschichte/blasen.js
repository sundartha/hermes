import daten from "../../lib/geschichte/ablauf.json";
import { glatt, strecke } from "./rechnen.js";

const SICHTBAR_AB = 0.002;
const ZIFFERN = 1;
const DECKKRAFT_STELLEN = 3;

const px = (wert) => `${wert.toFixed(ZIFFERN)}px`;

function setzeOderLoesche(element, name, wert) {
  if (wert === undefined) element.style.removeProperty(name);
  else element.style.setProperty(name, `${wert}em`);
}

function stehtInDerWelt(lage) {
  return lage.x !== undefined;
}

function ortInDerWelt(lage, stand) {
  if (!lage.hub) return [lage.x, lage.y];
  const [von, bis, weite] = lage.hub;
  return [lage.x, lage.y + weite * glatt(strecke(stand, von, bis))];
}

function verschiebung(lage, kamera, stand) {
  const { em } = kamera.mass;
  if (!stehtInDerWelt(lage)) return [0, (lage.tief ?? 0) * em];
  return kamera.imBild(stand, ...ortInDerWelt(lage, stand)).map((wert) => wert * em);
}

function setzeLage(element, { seite = "", spitze, ab, breite }) {
  element.setAttribute("data-seite", seite);
  element.setAttribute("data-spitze", spitze);
  setzeOderLoesche(element, "--spitze-ab", ab);
  setzeOderLoesche(element, "width", breite);
}

function hoehenMitAbstand(elemente) {
  const zu = elemente.map((element) => element.hidden);
  elemente.forEach((element) => element.toggleAttribute("hidden", false));
  const verlauf = getComputedStyle(elemente[0].parentElement);
  const abstand = parseFloat(verlauf.rowGap) || 0;
  const hoehen = elemente.map((element) => element.offsetHeight + abstand);
  elemente.forEach((element, nummer) => element.toggleAttribute("hidden", zu[nummer]));
  return hoehen;
}

export function neueBlasen(section, kamera) {
  const blasen = daten.blasen.map((eintrag) => {
    const element = section.querySelector(`[data-blase="${eintrag.id}"]`);
    return { ...eintrag, element, texte: [...element.querySelectorAll("p")] };
  });
  let lagen = {};
  let hoehen = [];

  function zeigeBlase({ id, element, da, weg, ab, texte }, hoehe, { stand, anteil }) {
    const ende = lagen[id].weg ?? weg;
    const deckkraft = anteil * strecke(stand, da - daten.rampe, da) * (1 - strecke(stand, ende, ende + daten.rampe));
    const [quer, tief] = verschiebung(lagen[id], kamera, stand);
    element.toggleAttribute("hidden", deckkraft <= SICHTBAR_AB);
    element.style.setProperty("opacity", deckkraft.toFixed(DECKKRAFT_STELLEN));
    element.style.setProperty("transform", `translate(${px(quer)},${px(tief)})`);
    element.style.setProperty("--nachruecken", px((deckkraft - 1) * hoehe));
    const fassung = ab.findLastIndex((beginn) => stand >= beginn);
    texte.forEach((text, nummer) => text.toggleAttribute("hidden", nummer !== fassung));
  }

  return {
    messe(lage) {
      lagen = lage.blasen;
      blasen.forEach(({ id, element }) => setzeLage(element, lagen[id]));
      hoehen = hoehenMitAbstand(blasen.map(({ element }) => element));
    },
    zeige: (stand, anteil) => blasen.forEach((blase, nummer) => zeigeBlase(blase, hoehen[nummer], { stand, anteil })),
  };
}
