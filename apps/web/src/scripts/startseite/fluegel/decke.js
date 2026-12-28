import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme } from "../../geschichte/rechnen.js";
import { mische } from "./start.js";

const { decke: MASS } = daten.bahn;

export function schriftVon(element) {
  const zeile = document.createRange();
  zeile.selectNodeContents(element);
  return zeile.getBoundingClientRect();
}

function tastenImKopf() {
  const boxen = [...document.querySelectorAll(MASS.tasten)].filter((taste) => taste.getClientRects().length > 0).map((taste) => taste.getBoundingClientRect());
  return { links: Math.min(...boxen.map(({ left }) => left)), unten: Math.max(...boxen.map(({ bottom }) => bottom)) };
}

export function halteUnterDemKopf(lage, hoeheJeBreite) {
  const tasten = tastenImKopf();
  const nah = glatt(klemme((lage.links + MASS.breite * lage.breite - tasten.links + MASS.links) / MASS.uebergang));
  if (nah === 0) return lage;
  const groesserImFlug = 1 + daten.flug.groesser * lage.luft;
  const breite = lage.breite / mische(1, groesserImFlug, nah);
  const hoehe = breite * groesserImFlug * hoeheJeBreite * MASS.hoeheUeberFuss;
  const [sitzend, dazu] = MASS.abstand;
  const unterDenTasten = Math.max(lage.oben, tasten.unten + sitzend + dazu * lage.luft + hoehe);
  return { ...lage, breite, oben: mische(lage.oben, unterDenTasten, nah) };
}
