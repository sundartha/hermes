import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme } from "../../geschichte/rechnen.js";
import { mische } from "./start.js";

const { decke: MASS } = daten.bahn;

export function schriftVon(element) {
  const zeile = document.createRange();
  zeile.selectNodeContents(element);
  return zeile.getBoundingClientRect();
}

export function halteUnterAnmelden(lage, hoeheJeBreite) {
  const schrift = schriftVon(document.querySelector(".kopf .k-text"));
  const nah = glatt(klemme((lage.links + MASS.breite * lage.breite - schrift.left + MASS.links) / MASS.uebergang));
  if (nah === 0) return lage;
  const groesserImFlug = 1 + daten.flug.groesser * lage.luft;
  const breite = lage.breite / mische(1, groesserImFlug, nah);
  const hoehe = breite * groesserImFlug * hoeheJeBreite * MASS.hoeheUeberFuss;
  const [sitzend, dazu] = MASS.abstand;
  const unterDerSchrift = Math.max(lage.oben, schrift.bottom + sitzend + dazu * lage.luft + hoehe);
  return { ...lage, breite, oben: mische(lage.oben, unterDerSchrift, nah) };
}
