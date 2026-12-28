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
  gescrollt > anteil ? Math.max(anteil, Math.min(gescrollt, MASS.hinaus)) : Math.min(anteil, Math.max(gescrollt, MASS.herein));

function amRand(lage, inhaltBis) {
  const frei = rechterRand() - inhaltBis;
  const breite = Math.max(MASS.fuellt * frei, MASS.mindestens * lage.breite);
  return { ...lage, breite, links: inhaltBis + HALB * breite + MASS.abstand * Math.min(breite, frei) };
}

const imFenster = (lage) => ({ ...lage, oben: Math.max(lage.oben, MASS.untenAb * lage.breite) });

function ueberDemHindernis(lage, { left, top }, abschnitt) {
  if (left < lage.links) return [];
  const { abstand, breiteJeHoehe } = MASS.ueberHindernis;
  const breite = Math.min(lage.breite, (top - abschnitt.getBoundingClientRect().top) * breiteJeHoehe);
  return [{ ...lage, links: mische(lage.links, left, HALB), oben: top - abstand * breite, breite }];
}

const inhaltBis = (abschnitt) => abschnitt.querySelector(".wrap")?.getBoundingClientRect().right ?? rechterRand() * MASS.bildBis;

function zumRand({ lage, abschnitt }) {
  const hindernis = abschnitt.querySelector(MASS.ueberHindernis.an);
  const umweg = hindernis ? ueberDemHindernis(lage, hindernis.getBoundingClientRect(), abschnitt) : [];
  const rand = amRand(umweg[0] ?? lage, inhaltBis(abschnitt));
  return [lage, ...umweg, rand, imFenster(rand)];
}

function nachStrecke(punkte, von, bis) {
  const laengen = punkte.slice(1).map(({ links, oben }, nummer) => Math.hypot(links - punkte[nummer].links, oben - punkte[nummer].oben));
  const summen = laengen.reduce((bisher, laenge) => [...bisher, bisher.at(-1) + laenge], [0]);
  return punkte.map((lage, nummer) => ({ lage, zeit: von + (bis - von) * (summen[nummer] / Math.max(1, summen.at(-1))) }));
}

function lageAuf(weg, stand) {
  const werte = Object.keys(weg[0].lage);
  const spalten = weg.map(({ lage, zeit }) => [zeit, ...werte.map((wert) => lage[wert])]);
  return Object.fromEntries(werte.map((wert, nummer) => [wert, ohneHalt(spalten, stand, nummer + 1)]));
}

export function amRandEntlang(von, nach, anteil) {
  const { hinaus, herein, nachDemFesten } = MASS;
  if (nach.lage.links > rechterRand()) return hinausgeflogen(von.lage, strecke(anteil, 0, hinaus));
  if (von.lage.links > rechterRand()) return hinausgeflogen(nach.lage, 1 - strecke(anteil, nachDemFesten, 1));
  const weg = [...nachStrecke(zumRand(von), 0, hinaus), ...nachStrecke(zumRand(nach).toReversed(), herein, 1)];
  const lage = lageAuf(weg, anteil);
  return { ...lage, luft: Math.max(lage.luft, luftBei(anteil)) };
}
