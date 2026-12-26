import daten from "../../lib/geschichte/ablauf.json";
import { senkungBei } from "./einblendungen.js";
import { klemme, glatt, imRahmen, spur, strecke } from "./rechnen.js";

const TELEFON_BREITE = 14.5;
const TELEFON_HOEHE = 30;
const BREITE_JE_HOEHE = TELEFON_BREITE / TELEFON_HOEHE;
const HALB = 2;
const ZIFFERN = 2;
const GROESSE_STELLEN = 3;
const SICHTBAR_AB = 0.01;
const SPALTEN_ANZAHL = 4;
const SPALTEN = [...Array(SPALTEN_ANZAHL).keys()].map((nummer) => nummer + 1);

function telefonBreite(telefon) {
  return telefon.art === "karte" ? telefon.breite : telefon.h * BREITE_JE_HOEHE;
}

function festePunkt(sitz, welt, stand) {
  const { lage, ortX, kamera } = welt;
  const telefon = lage.telefone[sitz.ort];
  const mitte = ortX[sitz.ort] + telefon.x + telefonBreite(telefon) / HALB;
  return [...kamera.imBild(stand, mitte, telefon.y + daten.bote.fuss), sitz.dreh, sitz.groesse * kamera.zoomBei(stand)];
}

function sitzeAmZettel({ lage, kamera, zettel }) {
  if (!lage.fluegelAmZettel) return [];
  const { em } = kamera.mass;
  const { staende, sitz: [quer, tief, ...rest] } = lage.fluegelAmZettel;
  const zettelEm = parseFloat(getComputedStyle(zettel).fontSize);
  return staende.map((stand) => [stand, zettel.offsetLeft / em + quer, (zettel.offsetTop + senkungBei(lage.zettel, stand) * zettelEm) / em + tief, ...rest]);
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
  return [...imBild(vor), ...sitze, ...sitzeAmZettel(welt)];
}

function frachtBei(stand) {
  const [auf, ab] = daten.bote.frachtRampe;
  return Math.max(0, ...daten.bote.fracht.map(([von, bis]) => strecke(stand, von, von + auf) * (1 - glatt(strecke(stand, bis - ab, bis)))));
}

export function neuerBote(element, { orte, kamera, teile }) {
  const ortX = Object.fromEntries(orte.map((ort) => [ort.dataset.teil, Number(ort.dataset.x)]));
  const welt = { lage: null, ortX, kamera, "zettel": teile.gastmahl };
  let bahn = [];
  const messe = (lage) => {
    welt.lage = lage;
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
    const fenster = [...daten.bote.ruhe, ...welt.lage.bote.map(({ von, bis }) => [von, bis])];
    const abstand = Math.min(1, ...fenster.map(([von, bis]) => (stand < von ? von - stand : stand > bis ? stand - bis : 0)));
    return klemme(abstand / daten.bote.teiler);
  };
  return { frachtBei, lageBei, luftBei, messe, setze, zeige };
}
