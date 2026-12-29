import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme } from "../../geschichte/rechnen.js";
import { merkbar } from "../../geschichte/masse.js";
import { mische } from "./start.js";

const { decke: MASS } = daten.bahn;

export const schriftVon = merkbar((element) => {
  const zeile = document.createRange();
  zeile.selectNodeContents(element);
  return zeile.getBoundingClientRect();
});

const tastenImKopf = merkbar(() => {
  const boxen = [...document.querySelectorAll(MASS.tasten)].filter((taste) => taste.getClientRects().length > 0).map((taste) => taste.getBoundingClientRect());
  return { links: Math.min(...boxen.map(({ left }) => left)), unten: Math.max(...boxen.map(({ bottom }) => bottom)) };
});

export function halteUnterDemKopf(lage, hoeheJeBreite) {
  const tasten = tastenImKopf();
  const nah = glatt(klemme((lage.links + MASS.breite * lage.breite - tasten.links + MASS.links) / MASS.uebergang));
  if (nah === 0) return lage;
  const groesserImFlug = 1 + daten.flug.groesser * lage.luft;
  const [sitzend, dazu] = MASS.abstand;
  const decke = tasten.unten + sitzend + dazu * lage.luft;
  const volleHoehe = lage.breite * hoeheJeBreite * MASS.hoeheUeberFuss;
  const passt = Math.max(MASS.kleinstens, Math.min(1, (lage.oben - decke) / volleHoehe));
  const unterDenTasten = Math.max(lage.oben, decke + passt * volleHoehe);
  return { ...lage, breite: lage.breite * mische(1, passt / groesserImFlug, nah), oben: mische(lage.oben, unterDenTasten, nah) };
}
