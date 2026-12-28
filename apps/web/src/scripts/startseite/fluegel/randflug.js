import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme, ohneHalt, strecke } from "../../geschichte/rechnen.js";
import { luftBei, mische } from "./start.js";

const { rand: MASS } = daten.bahn;
const HALB = 0.5;

const rechterRand = () => document.documentElement.clientWidth;

export const hinterDemRand = (breite, weite = MASS.dahinter) => rechterRand() + weite * breite;

const zwischen = (von, nach, anteil) => Object.fromEntries(Object.keys(von).map((wert) => [wert, mische(von[wert], nach[wert], anteil)]));

function hinausgeflogen(lage, draussen, weite) {
  const { links } = zwischen(lage, { links: hinterDemRand(lage.breite, weite) }, glatt(draussen));
  return { ...lage, links, luft: Math.max(lage.luft, luftBei(draussen * HALB)) };
}

export function hereingeflogen(lage, drinnen, ueberDemFenster) {
  const amRandZuSehen = mische(MASS.dahinter, MASS.amRandZuSehen, glatt(klemme(ueberDemFenster / (MASS.taucht * innerHeight))));
  return hinausgeflogen(lage, 1 - drinnen, amRandZuSehen);
}

export const hebtFruehAb = (anteil, gescrollt) =>
  gescrollt > anteil ? Math.max(anteil, Math.min(gescrollt, MASS.hinaus[0])) : Math.min(anteil, Math.max(gescrollt, 1 - MASS.herein[0]));

function amRand(lage, inhaltBis) {
  const frei = rechterRand() - inhaltBis;
  const breite = Math.max(MASS.fuellt * frei, MASS.mindestens * lage.breite);
  return { ...lage, breite, links: inhaltBis + HALB * breite + MASS.abstand * Math.min(breite, frei) };
}

const imFenster = (lage) => ({ ...lage, oben: Math.max(MASS.untenAb * lage.breite, Math.min(lage.oben, MASS.obenBis * innerHeight)) });

export function wechselZu(abschnitt) {
  const { top } = abschnitt.getBoundingClientRect();
  const nochZuScrollen = document.documentElement.scrollHeight - innerHeight - scrollY;
  return { weg: Math.max(1, innerHeight - Math.max(0, top - nochZuScrollen)), rest: Math.max(0, Math.min(top, nochZuScrollen)) };
}

const inhaltBis = (abschnitt) => abschnitt.querySelector(".wrap")?.getBoundingClientRect().right ?? rechterRand() * MASS.bildBis;

function lageAuf(weg, stand) {
  const werte = Object.keys(weg[0].lage);
  const spalten = weg.map(({ lage, zeit }) => [zeit, ...werte.map((wert) => lage[wert])]);
  return Object.fromEntries(werte.map((wert, nummer) => [wert, ohneHalt(spalten, stand, nummer + 1)]));
}

function teileEin(hin, amRandWeit, her) {
  const ganz = Math.max(1, hin + amRandWeit + her);
  const [hinaus, herein] = [[hin, MASS.hinaus], [her, MASS.herein]].map(([weit, [von, bis]]) => Math.max(von, Math.min(bis, weit / ganz)));
  return { hinaus, herein: 1 - herein };
}

export function amRandEntlang(von, nach, anteil) {
  if (nach.lage.links > rechterRand()) return hinausgeflogen(von.lage, strecke(anteil, 0, MASS.hinaus[0]));
  if (von.lage.links > rechterRand()) return hinausgeflogen(nach.lage, 1 - strecke(anteil, MASS.nachDemFesten, 1));
  const { weg: ganz, rest } = wechselZu(nach.abschnitt);
  const [ab, an] = [von, nach].map(({ lage, abschnitt }) => amRand(lage, inhaltBis(abschnitt)));
  const obenAb = von.lage.oben + ganz - rest;
  const obenAn = nach.lage.oben - rest;
  const { hinaus, herein } = teileEin(ab.links - von.lage.links, Math.abs(obenAn - obenAb), an.links - nach.lage.links);
  const weg = [
    { zeit: 0, lage: von.lage },
    { zeit: hinaus, lage: imFenster({ ...ab, oben: obenAb - hinaus * ganz }) },
    { zeit: herein, lage: imFenster({ ...an, oben: obenAn + MASS.vonUnten * (1 - herein) * ganz }) },
    { zeit: 1, lage: nach.lage },
  ];
  const lage = lageAuf(weg, anteil);
  return { ...lage, luft: Math.max(lage.luft, luftBei(anteil)) };
}
