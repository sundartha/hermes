import daten from "../../lib/geschichte/ablauf.json";
import { senkungBei } from "./einblendungen.js";
import { klemme, glatt, imRahmen, spur, strecke } from "./rechnen.js";

const HALB = 2;
const ZIFFERN = 2;
const GROESSE_STELLEN = 3;
const SICHTBAR_AB = 0.01;
const SPALTEN_ANZAHL = 4;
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
  return [...kamera.imBild(stand, mitte, oben + daten.bote.fuss), sitz.dreh, sitz.groesse * kamera.zoomBei(stand)];
}

function sitzeAmZettel({ lage, kamera, zettel }) {
  const { em } = kamera.mass;
  const { staende, sitz: [quer, tief, ...rest] } = lage.fluegelAmZettel;
  zettel.style.removeProperty("--schluss");
  const zettelEm = parseFloat(getComputedStyle(zettel).fontSize);
  return staende.map((stand) => [stand, zettel.offsetLeft / em + quer, (zettel.offsetTop + senkungBei(lage.zettel, stand) * zettelEm) / em + tief, ...rest]);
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

function sitzeAmTitel(welt) {
  const { bis, sitz } = welt.lage.fluegelAmTitel;
  const platz = sitzAnDerSchrift(welt, welt.titelende, sitz);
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
  const { lage, kamera } = welt;
  const { vor, nach } = lage.flug;
  const imBild = (punkte) => punkte.map(([stand, quer, ...rest]) => [stand, imRahmen(quer, kamera.mass.breite), ...rest]);
  const sitze = lage.bote.flatMap((sitz, nummer) => [
    [sitz.von, ...festePunkt(sitz, welt, sitz.von)],
    [sitz.bis, ...festePunkt(sitz, welt, sitz.bis)],
    ...imBild(nach[nummer]),
  ]);
  return [...sitzeAmTitel(welt), ...imBild(vor), ...sitze, ...vomZettelZumSatz(welt)];
}

function ruhezeiten({ bote, fluegelAmTitel, fluegelAmZettel, fluegelAmSatz }) {
  const { staende } = fluegelAmZettel;
  return [[-Infinity, fluegelAmTitel.bis], ...bote.map(({ von, bis }) => [von, bis]), [staende[0], staende.at(-1)], [fluegelAmSatz.ab, Infinity]];
}

function frachtBei(stand) {
  const [auf, ab] = daten.bote.frachtRampe;
  return Math.max(0, ...daten.bote.fracht.map(([von, bis]) => strecke(stand, von, von + auf) * (1 - glatt(strecke(stand, bis - ab, bis)))));
}

export function neuerBote(element, { orte, kamera, teile, rahmen }) {
  const welt = { lage: null, kanten: {}, kamera, rahmen, "zettel": teile.gastmahl, "schlusspunkt": teile.schlusspunkt, "titelende": teile.titel.querySelector("h2 > :last-child") };
  let bahn = [];
  const messe = (lage) => {
    welt.lage = lage;
    welt.kanten = Object.fromEntries(orte.map((ort) => [ort.dataset.teil, gemesseneOberkante(ort)]));
    bahn = bahnDer(welt);
  };
  const lageBei = (stand) => {
    const sitz = welt.lage.bote.find(({ von, bis }) => stand >= von && stand <= bis);
    return sitz ? festePunkt(sitz, welt, stand) : SPALTEN.map((spalte) => spur(bahn, stand, spalte));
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
    return klemme(abstand / daten.bote.teiler);
  };
  return { frachtBei, lageBei, luftBei, messe, setze, zeige };
}
