import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme, strecke } from "../../geschichte/rechnen.js";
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

export const hereingeflogen = (lage, drinnen) => hinausgeflogen(lage, 1 - drinnen, MASS.amRandZuSehen);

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
  if (nach.lage.links > rechterRand()) return hinausgeflogen(von.lage, strecke(anteil, 0, hinaus));
  if (von.lage.links > rechterRand()) return hinausgeflogen(nach.lage, 1 - strecke(anteil, nachDemFesten, 1));
  const weg = [...nachStrecke(zumRand(von), 0, hinaus), ...nachStrecke(zumRand(nach).toReversed(), herein, 1)];
  const lage = mitRundenEcken(weg, anteil);
  return { ...lage, luft: Math.max(lage.luft, luftBei(anteil)) };
}
