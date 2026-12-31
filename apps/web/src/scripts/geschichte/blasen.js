import daten from "../../lib/geschichte/ablauf.json";
import { glatt, strecke } from "./rechnen.js";

const SICHTBAR_AB = 0.002;
const ZIFFERN = 1;
const DECKKRAFT_STELLEN = 3;
const PLATZ_BIS = 0.5;
const KOEPFE_HOCH = 56;
const SPITZE_VOM_RAND = 2;
const SPITZE_BRAUCHT = 4;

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
  if (!stehtInDerWelt(lage)) return [0, ((lage.tief ?? 0) + (1 - kamera.zoomBei(stand)) * KOEPFE_HOCH + kamera.tiefBei(stand)) * em];
  return kamera.imBild(stand, ...ortInDerWelt(lage, stand)).map((wert) => wert * em);
}

function setzeLage(element, { seite = "", spitze, ab, breite }) {
  element.setAttribute("data-seite", seite);
  element.setAttribute("data-spitze", spitze);
  setzeOderLoesche(element, "--spitze-ab", ab);
  setzeOderLoesche(element, "width", breite);
}

function richteSpitzeAus({ element, da }, lage, { kamera, bettRueckt }) {
  if (lage.zeigtAuf === undefined) return;
  const schrift = parseFloat(getComputedStyle(element).fontSize);
  const breite = element.offsetWidth / schrift;
  const [mund] = kamera.imBild(da, lage.zeigtAuf + (lage.ruecktMitBett ? bettRueckt : 0), 0);
  const vonLinks = (mund * kamera.mass.em - element.offsetLeft - element.offsetParent.offsetLeft) / schrift;
  const vomRand = lage.spitze === "l" ? vonLinks : breite - vonLinks;
  setzeOderLoesche(element, "--spitze-ab", Math.max(SPITZE_VOM_RAND, Math.min(vomRand, breite - SPITZE_BRAUCHT)).toFixed(ZIFFERN));
}

function hoehenMitAbstand(elemente, solangeAlleStehen) {
  const zu = elemente.map((element) => element.hidden);
  elemente.forEach((element) => element.toggleAttribute("hidden", false));
  const verlauf = getComputedStyle(elemente[0].parentElement);
  const abstand = parseFloat(verlauf.rowGap) || 0;
  const hoehen = elemente.map((element) => element.offsetHeight + abstand);
  solangeAlleStehen();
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
    const offen = strecke(stand, da - daten.rampe, da) * (1 - strecke(stand, ende, ende + daten.rampe));
    const platz = strecke(offen, 0, PLATZ_BIS);
    const deckkraft = anteil * strecke(offen, PLATZ_BIS, 1);
    const [quer, tief] = verschiebung(lagen[id], kamera, stand);
    element.toggleAttribute("hidden", anteil * offen <= SICHTBAR_AB);
    element.style.setProperty("opacity", deckkraft.toFixed(DECKKRAFT_STELLEN));
    element.style.setProperty("transform", `translate(${px(quer)},${px(tief)})`);
    element.style.setProperty("--nachruecken", px((platz - 1) * hoehe));
    const fassung = ab.findLastIndex((beginn) => stand >= beginn);
    texte.forEach((text, nummer) => text.toggleAttribute("hidden", nummer !== fassung));
  }

  return {
    messe(lage, bettRueckt) {
      lagen = lage.blasen;
      blasen.forEach(({ id, element }) => setzeLage(element, lagen[id]));
      hoehen = hoehenMitAbstand(blasen.map(({ element }) => element), () => blasen.forEach((blase) => richteSpitzeAus(blase, lagen[blase.id], { kamera, bettRueckt })));
    },
    zeige: (stand, anteil) => blasen.forEach((blase, nummer) => zeigeBlase(blase, hoehen[nummer], { stand, anteil })),
  };
}
