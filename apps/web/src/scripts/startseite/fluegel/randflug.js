import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme, strecke } from "../../geschichte/rechnen.js";
import { luftBei, mische } from "./start.js";

const { rand: MASS } = daten.bahn;
const HALB = 0.5;

export const hinterDemRand = (breite) => innerWidth + MASS.dahinter * breite;

const zwischen = (von, nach, anteil) => Object.fromEntries(Object.keys(von).map((wert) => [wert, mische(von[wert], nach[wert], anteil)]));

export function hinausgeflogen(lage, draussen) {
  const { links } = zwischen(lage, { links: hinterDemRand(lage.breite) }, glatt(draussen));
  return { ...lage, links, luft: Math.max(lage.luft, luftBei(draussen * HALB)) };
}

export function ausserhalbVorbei(von, nach, anteil) {
  const { hinaus, herein } = MASS;
  return anteil < hinaus ? hinausgeflogen(von, anteil / hinaus) : hinausgeflogen(nach, 1 - strecke(anteil, herein, 1));
}

export const hebtFruehAb = (anteil, gescrollt) =>
  gescrollt > anteil ? Math.max(anteil, Math.min(gescrollt, MASS.hinaus)) : Math.min(anteil, Math.max(gescrollt, MASS.herein));

function amRand(lage, inhaltBis) {
  const breite = Math.max(MASS.fuellt * (innerWidth - inhaltBis), MASS.mindestens * lage.breite);
  return { ...lage, breite, links: inhaltBis + (HALB + MASS.abstand) * breite };
}

const imFenster = (lage) => ({ ...lage, oben: Math.max(lage.oben, MASS.untenAb * lage.breite) });

function ueberDemHindernis(lage, { left, top }, abschnitt) {
  if (left < lage.links) return [];
  const { abstand, breiteJeHoehe } = MASS.ueberHindernis;
  const breite = Math.min(lage.breite, (top - abschnitt.getBoundingClientRect().top) * breiteJeHoehe);
  return [{ ...lage, links: mische(lage.links, left, HALB), oben: top - abstand * breite, breite }];
}

function zumRand({ lage, abschnitt }) {
  const hindernis = abschnitt.querySelector(MASS.ueberHindernis.an);
  const umweg = hindernis ? ueberDemHindernis(lage, hindernis.getBoundingClientRect(), abschnitt) : [];
  const { right } = abschnitt.querySelector(".wrap").getBoundingClientRect();
  const rand = amRand(umweg[0] ?? lage, right);
  return [lage, ...umweg, rand, imFenster(rand)];
}

function nachStrecke(punkte, von, bis) {
  const laengen = punkte.slice(1).map(({ links, oben }, nummer) => Math.hypot(links - punkte[nummer].links, oben - punkte[nummer].oben));
  const summen = laengen.reduce((bisher, laenge) => [...bisher, bisher.at(-1) + laenge], [0]);
  return punkte.map((lage, nummer) => ({ lage, zeit: von + (bis - von) * (summen[nummer] / Math.max(1, summen.at(-1))) }));
}

function lageAuf(weg, stand) {
  const nummer = Math.max(1, weg.findIndex(({ zeit }) => stand <= zeit));
  const [von, nach] = [weg[nummer - 1], weg[nummer]];
  return zwischen(von.lage, nach.lage, strecke(stand, von.zeit, nach.zeit));
}

function mitRundenEcken(weg, stand) {
  const { rundung } = MASS;
  const weite = Math.min(rundung.weite, stand, 1 - stand);
  const lagen = rundung.proben.map((versatz) => lageAuf(weg, klemme(stand + versatz * weite)));
  const mittel = (wert) => lagen.reduce((summe, lage) => summe + lage[wert], 0) / lagen.length;
  return Object.fromEntries(Object.keys(lagen[0]).map((wert) => [wert, mittel(wert)]));
}

export function amRandEntlang(von, nach, anteil) {
  const { hinaus, herein, nachDemFesten } = MASS;
  if (von.lage.links > innerWidth) return hinausgeflogen(nach.lage, 1 - strecke(anteil, nachDemFesten, 1));
  const weg = [...nachStrecke(zumRand(von), 0, hinaus), ...nachStrecke(zumRand(nach).toReversed(), herein, 1)];
  const lage = mitRundenEcken(weg, anteil);
  return { ...lage, luft: Math.max(lage.luft, luftBei(anteil)) };
}
