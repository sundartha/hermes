import daten from "../../lib/geschichte/ablauf.json";
import { senkungBei } from "./einblendungen.js";
import { klemme, glatt, ohneHalt, strecke } from "./rechnen.js";

const HALB = 2;
const ZIFFERN = 2;
const GROESSE_STELLEN = 3;
const SICHTBAR_AB = 0.01;
const SPALTEN_ANZAHL = 4;
const HALBE_FLUEGELBREITE = 6;
const HALBE_FLUEGELHOEHE = 8;
const bogenBei = (anteil) => Math.sin(Math.PI * anteil);
const SPALTEN = [...Array(SPALTEN_ANZAHL).keys()].map((nummer) => nummer + 1);

function gemesseneOberkante(ort) {
  const geraet = ort.querySelector(".fp-halter");
  if (!geraet) return null;
  const em = parseFloat(getComputedStyle(ort).fontSize);
  return { "mitte": Number(ort.dataset.x) + (geraet.offsetLeft + geraet.offsetWidth / HALB) / em, "oben": geraet.offsetTop / em };
}

function festePunkt(sitz, welt, stand) {
  const { kanten, kamera } = welt;
  const { mitte, oben } = kanten[sitz.ort];
  const groesse = sitz.groesse * kamera.zoomBei(stand);
  const [quer, tief] = kamera.imBild(stand, mitte, oben + daten.bote.fuss);
  const rand = HALBE_FLUEGELBREITE * groesse;
  return [Math.max(rand, Math.min(kamera.mass.breite - rand, quer)), tief, sitz.dreh, groesse];
}

function sitzeAmZettel({ lage, kamera, zettel }) {
  const { em } = kamera.mass;
  const { staende, sitz: [quer, tief, ...rest] } = lage.fluegelAmZettel;
  zettel.style.removeProperty("--schluss");
  const zettelEm = parseFloat(getComputedStyle(zettel).fontSize);
  return staende.map((stand) => [stand, zettel.offsetLeft / em + quer, (zettel.offsetTop + senkungBei(lage.zettel, stand) * zettelEm) / em + tief, ...rest]);
}

function sitzeAufDerKarte({ lage, kamera, karte }) {
  if (!lage.fluegelAufDerKarte) return [];
  const { em } = kamera.mass;
  const { staende, sitz: [quer, tief, dreh, groesse] } = lage.fluegelAufDerKarte;
  const kartenEm = parseFloat(getComputedStyle(karte).fontSize) / em;
  const rechts = (karte.offsetLeft + karte.offsetWidth) / em;
  return staende.map((stand) => [stand, rechts + quer * kartenEm, karte.offsetTop / em + tief * kartenEm, dreh, groesse * kartenEm]);
}

function sitzAnDerSchrift({ kamera, rahmen }, schrift, [quer, tief, dreh, groesse]) {
  const { em } = kamera.mass;
  const schriftEm = parseFloat(getComputedStyle(schrift).fontSize) / em;
  const bild = rahmen.getBoundingClientRect();
  const zeile = document.createRange();
  zeile.selectNodeContents(schrift);
  const box = zeile.getBoundingClientRect();
  return [(box.right - bild.left) / em + quer * schriftEm, (box.top - bild.top) / em + tief * schriftEm, dreh, groesse * schriftEm];
}

function sitzUeberDerMitte({ kamera, rahmen }, schrift, [quer, tief, dreh, groesse]) {
  const { em } = kamera.mass;
  const schriftEm = parseFloat(getComputedStyle(schrift).fontSize) / em;
  const [bild, zeile] = [rahmen, schrift].map((element) => element.getBoundingClientRect());
  return [bild.width / HALB / em + quer * schriftEm, (zeile.top - bild.top) / em + tief * schriftEm, dreh, groesse * schriftEm];
}

function sitzeAmTitel(welt) {
  const { bis, sitz } = welt.lage.fluegelAmTitel;
  const platz = sitzUeberDerMitte(welt, welt.titelanfang, sitz);
  return [[0, ...platz], [bis, ...platz]];
}

function sitzAmSatz(welt) {
  const { ab, sitz } = welt.lage.fluegelAmSatz;
  return [ab, ...sitzAnDerSchrift(welt, welt.schlusspunkt, sitz)];
}

function vomZettelZumSatz(welt) {
  const amZettel = sitzeAmZettel(welt);
  const [, zettelX, zettelY] = amZettel.at(-1);
  const amSatz = sitzAmSatz(welt);
  const [, satzX, satzY] = amSatz;
  const [stand, quer, hub, ...rest] = welt.lage.flug.zumSatz;
  return [...amZettel, [stand, (zettelX + satzX) / HALB + quer, Math.min(zettelY, satzY) + hub, ...rest], amSatz];
}

function bahnDer(welt) {
  const sitze = welt.lage.bote.flatMap((sitz) => [sitz.von, sitz.bis].map((stand) => [stand, ...festePunkt(sitz, welt, stand)]));
  const unterwegs = [...sitze, ...sitzeAufDerKarte(welt)].sort(([frueher], [spaeter]) => frueher - spaeter);
  return [...sitzeAmTitel(welt), ...unterwegs, ...vomZettelZumSatz(welt)];
}

function ruhezeiten({ bote, fluegelAufDerKarte, fluegelAmTitel, fluegelAmZettel, fluegelAmSatz }) {
  const { staende } = fluegelAmZettel;
  return [[-Infinity, fluegelAmTitel.bis], ...bote.map(({ von, bis }) => [von, bis]), ...(fluegelAufDerKarte ? [fluegelAufDerKarte.staende] : []), [staende[0], staende.at(-1)], [fluegelAmSatz.ab, Infinity]];
}

function frachtBei(stand) {
  const [auf, ab] = daten.bote.frachtRampe;
  return Math.max(0, ...daten.bote.fracht.map(([von, bis]) => strecke(stand, von, von + auf) * (1 - glatt(strecke(stand, bis - ab, bis)))));
}

export function neuerBote(element, { orte, kamera, fahrt, teile, rahmen }) {
  const welt = { lage: null, kanten: {}, kamera, rahmen, "zettel": teile.gastmahl, "karte": teile["hermes-fenster"], "schlusspunkt": teile.schlusspunkt, "titelanfang": teile.titel.querySelector("p") };
  let bahn = [];
  const messe = (lage) => {
    welt.lage = lage;
    welt.kanten = Object.fromEntries(orte.map((ort) => [ort.dataset.teil, gemesseneOberkante(ort)]));
    bahn = bahnDer(welt);
  };
  const lageAmHalt = (stand) => {
    const sitz = welt.lage.bote.find(({ von, bis }) => stand >= von && stand <= bis);
    return sitz ? festePunkt(sitz, welt, stand) : SPALTEN.map((spalte) => ohneHalt(bahn, stand, spalte));
  };
  const lageBei = (stand) => {
    const [links, oben, dreh, groesse] = SPALTEN.map((spalte) => fahrt.direkt(stand, (halt) => lageAmHalt(halt)[spalte - 1]));
    const luftNachOben = Math.max(0, oben - HALBE_FLUEGELHOEHE * groesse);
    return [links, oben - bogenBei(fahrt.anteilBei(stand)) * Math.min(daten.bote.bogen, luftNachOben), dreh, groesse];
  };
  const setze = ([links, oben, dreh, groesse]) => {
    element.style.setProperty("transform", `translate(${links.toFixed(ZIFFERN)}em,${oben.toFixed(ZIFFERN)}em) rotate(${dreh.toFixed(1)}deg) scale(${groesse.toFixed(GROESSE_STELLEN)})`);
  };
  const zeige = (stand) => {
    const [links, oben, dreh, groesse] = lageBei(stand);
    const sicht = strecke(stand, ...daten.bote.an);
    element.style.setProperty("visibility", sicht > SICHTBAR_AB ? "inherit" : "hidden");
    if (!document.documentElement.classList.contains("flug-an")) setze([links, oben, dreh, groesse * klemme(sicht)]);
    element.style.setProperty("--fr", frachtBei(stand).toFixed(ZIFFERN));
    element.classList.toggle("leer", stand > daten.bote.leerAb);
  };
  const luftBei = (stand) => {
    const abstand = Math.min(1, ...ruhezeiten(welt.lage).map(([von, bis]) => (stand < von ? von - stand : stand > bis ? stand - bis : 0)));
    return klemme(Math.max(fahrt.anteilBei(stand) > 0 ? 0 : abstand / daten.bote.teiler, bogenBei(fahrt.anteilBei(stand)) * daten.bote.luftJeBogen));
  };
  return { frachtBei, lageBei, luftBei, messe, setze, zeige };
}
