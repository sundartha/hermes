import daten from "../../lib/geschichte/ablauf.json";
import { senkungBei } from "./einblendungen.js";
import { neueFracht } from "./fracht.js";
import { klemme, glatt, ohneHalt, strecke } from "./rechnen.js";

const HALB = 2;
const ZIFFERN = 2;
const GROESSE_STELLEN = 3;
const SICHTBAR_AB = 0.01;
const SPALTEN_ANZAHL = 4;
const HALBE_FLUEGELBREITE = 6;
const HALBE_FLUEGELHOEHE = 8;
const bogenBei = (anteil) => Math.sin(Math.PI * anteil);
const ORT_HOEHE = 100;
const zwischen = (spanne) => spanne && ((anteil) => glatt(strecke(anteil, ...spanne)));
const imTaktDerFahrt = (spanne) => (anteil) => glatt(strecke(Math.sqrt(anteil), ...spanne));
const nochOben = ({ hinunter, landung }, anteil) => (landung ? imTaktDerFahrt(landung)(1 - anteil) : 1 - zwischen(hinunter)(anteil));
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

function bahnDer(welt) {
  const sitze = welt.lage.bote.flatMap((sitz) => [sitz.von, sitz.bis].map((stand) => [stand, ...festePunkt(sitz, welt, stand)]));
  return [...sitzeAmTitel(welt), ...sitze, ...sitzeAmZettel(welt), sitzAmSatz(welt)];
}

function ruhezeiten({ bote, fluegelAmTitel, fluegelAmZettel, fluegelAmSatz }) {
  const { staende } = fluegelAmZettel;
  return [[-Infinity, fluegelAmTitel.bis], ...bote.map(({ von, bis }) => [von, bis]), [staende[0], staende.at(-1)], [fluegelAmSatz.ab, Infinity]];
}

export function neuerBote(element, { orte, kamera, fahrt, teile, rahmen }) {
  const welt = { lage: null, kanten: {}, kamera, rahmen, "zettel": teile.gastmahl, "schlusspunkt": teile.schlusspunkt, "titelanfang": teile.titel.querySelector("p") };
  const fracht = neueFracht(daten.bote.fracht, daten.bote.frachtMs);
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
    const weg = welt.lage.wege[fahrt.nummerBei(stand)] ?? {};
    const { ueber, hinauf, seitwaerts, quer, hoch } = weg;
    const formen = [zwischen(quer), zwischen(hoch)];
    const [links, oben, dreh, groesse] = SPALTEN.map((spalte) => fahrt.direkt(stand, (halt) => lageAmHalt(halt)[spalte - 1], formen[spalte - 1]));
    const anteil = fahrt.anteilBei(stand);
    const seitlich = links + bogenBei(anteil) * (seitwaerts ?? 0);
    if (ueber === undefined) return [seitlich, oben, dreh, groesse];
    const ueberDenKoepfen = Math.max(HALBE_FLUEGELHOEHE * groesse, kamera.mass.hoehe - ORT_HOEHE + ueber);
    return [seitlich, oben + Math.min(0, ueberDenKoepfen - oben) * imTaktDerFahrt(hinauf)(anteil) * nochOben(weg, anteil), dreh, groesse];
  };
  const setze = ([links, oben, dreh, groesse]) => {
    element.style.setProperty("transform", `translate(${links.toFixed(ZIFFERN)}em,${oben.toFixed(ZIFFERN)}em) rotate(${dreh.toFixed(1)}deg) scale(${groesse.toFixed(GROESSE_STELLEN)})`);
  };
  const zeige = (stand) => {
    const [links, oben, dreh, groesse] = lageBei(stand);
    const sicht = strecke(stand, ...daten.bote.an);
    element.style.setProperty("visibility", sicht > SICHTBAR_AB ? "inherit" : "hidden");
    if (!document.documentElement.classList.contains("flug-an")) setze([links, oben, dreh, groesse * klemme(sicht)]);
  };
  const weiter = (ms, ort, sofort) => {
    fracht.weiter(ms, ort, sofort);
    element.style.setProperty("--fr", fracht.wert().toFixed(GROESSE_STELLEN));
  };
  const luftBei = (stand) => {
    const abstand = Math.min(1, ...ruhezeiten(welt.lage).map(([von, bis]) => (stand < von ? von - stand : stand > bis ? stand - bis : 0)));
    return klemme(Math.max(fahrt.anteilBei(stand) > 0 ? 0 : abstand / daten.bote.teiler, bogenBei(fahrt.anteilBei(stand)) * daten.bote.luftJeBogen));
  };
  return { "bewegtSich": fracht.bewegtSich, "traegt": fracht.wert, weiter, lageBei, luftBei, messe, setze, zeige };
}
