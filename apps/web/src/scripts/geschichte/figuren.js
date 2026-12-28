import daten from "../../lib/geschichte/ablauf.json";
import { neueHaltung, neuesNicken } from "./haltung.js";

const LAGE_STELLEN = 3;
const MUNTER_AB = 0.2;

const { seite, tiefe, dreh, dauerMs } = daten.wachen;

function neueFigur(section, { ort, teil, szene, wach, nick = [] }) {
  const element = section.querySelector(`[data-teil="${ort}"] [data-teil="${teil}"]`);
  const nicken = neuesNicken(nick, daten.wachen);
  const haltung = wach && neueHaltung(wach, dauerMs);
  return {
    weiter(ms, standDerSzene, sofort) {
      const stand = standDerSzene(szene);
      nicken.weiter(ms, stand, sofort);
      haltung?.weiter(ms, stand, sofort);
      const muede = haltung ? 1 - haltung.wert() : 0;
      element.style.setProperty("transform", `translate(${(seite * muede).toFixed(LAGE_STELLEN)}em,${(tiefe * muede).toFixed(LAGE_STELLEN)}em) rotate(${(dreh * muede + nicken.winkel()).toFixed(LAGE_STELLEN)}deg)`);
      element.classList.toggle("ist-wach", 1 - muede > MUNTER_AB);
    },
    bewegtSich: () => nicken.bewegtSich() || Boolean(haltung?.bewegtSich()),
  };
}

function neueZuhoerer(section, { szene, wann }) {
  const elemente = [...section.querySelectorAll("[data-neigung]")];
  const haltung = neueHaltung(wann, dauerMs);
  return {
    weiter(ms, standDerSzene, sofort) {
      haltung.weiter(ms, standDerSzene(szene), sofort);
      elemente.forEach((element) => element.style.setProperty("transform", `rotate(${(Number(element.dataset.neigung) * haltung.wert()).toFixed(LAGE_STELLEN)}deg)`));
    },
    bewegtSich: haltung.bewegtSich,
  };
}

export function neueFiguren(section) {
  const alle = [...daten.figuren.map((eintrag) => neueFigur(section, eintrag)), neueZuhoerer(section, daten.hoert)];
  return {
    weiter: (ms, standDerSzene, sofort) => alle.forEach((figur) => figur.weiter(ms, standDerSzene, sofort)),
    bewegtSich: () => alle.some((figur) => figur.bewegtSich()),
  };
}
