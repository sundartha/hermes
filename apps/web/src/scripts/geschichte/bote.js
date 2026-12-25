import daten from "../../lib/geschichte/ablauf.json";
import { klemme, glatt, spur, strecke } from "./rechnen.js";

const TELEFON_BREITE = 14.5;
const TELEFON_HOEHE = 30;
const BREITE_JE_HOEHE = TELEFON_BREITE / TELEFON_HOEHE;
const HALB = 2;
const ZIFFERN = 2;
const GROESSE_STELLEN = 3;
const SICHTBAR_AB = 0.01;

function telefonBreite(telefon) {
  return telefon.art === "karte" ? telefon.breite : telefon.h * BREITE_JE_HOEHE;
}

function festePunkt(sitz, welt, stand) {
  const { lage, ortX } = welt;
  const telefon = lage.telefone[sitz.ort];
  const mitte = ortX[sitz.ort] + telefon.x + telefonBreite(telefon) / HALB;
  return [mitte - spur(daten.kamera, stand), telefon.y + daten.bote.fuss, sitz.dreh, sitz.groesse];
}

function bahnDer(welt) {
  const { lage } = welt;
  const sitze = lage.bote.flatMap((sitz, nummer) => [
    [sitz.von, ...festePunkt(sitz, welt, sitz.von)],
    [sitz.bis, ...festePunkt(sitz, welt, sitz.bis)],
    ...daten.bote.nach[nummer],
  ]);
  return [...daten.bote.vor, ...sitze];
}

function linie(bahn, stand) {
  const nummer = bahn.findIndex(([ab]) => ab >= stand);
  if (nummer < 0) return bahn[bahn.length - 1].slice(1);
  if (nummer === 0) return bahn[0].slice(1);
  const [von, bis] = [bahn[nummer - 1], bahn[nummer]];
  const anteil = strecke(stand, von[0], bis[0]);
  return von.slice(1).map((wert, stelle) => wert + (bis[stelle + 1] - wert) * anteil);
}

function frachtBei(stand) {
  const [auf, ab] = daten.bote.frachtRampe;
  return Math.max(0, ...daten.bote.fracht.map(([von, bis]) => strecke(stand, von, von + auf) * (1 - glatt(strecke(stand, bis - ab, bis)))));
}

export function neuerBote(element, lage, orte) {
  const ortX = Object.fromEntries(orte.map((ort) => [ort.dataset.teil, Number(ort.dataset.x)]));
  const welt = { lage, ortX };
  const bahn = bahnDer(welt);
  const lageBei = (stand) => {
    const sitz = lage.bote.find(({ von, bis }) => stand >= von && stand <= bis);
    return sitz ? festePunkt(sitz, welt, stand) : linie(bahn, stand);
  };
  const zeige = (stand) => {
    const [links, oben, dreh, groesse] = lageBei(stand);
    const sicht = strecke(stand, ...daten.bote.an);
    element.style.setProperty("visibility", sicht > SICHTBAR_AB ? "inherit" : "hidden");
    element.style.setProperty("transform", `translate(${links.toFixed(ZIFFERN)}em,${oben.toFixed(ZIFFERN)}em) rotate(${dreh.toFixed(1)}deg) scale(${(groesse * klemme(sicht)).toFixed(GROESSE_STELLEN)})`);
    element.style.setProperty("--fr", frachtBei(stand).toFixed(ZIFFERN));
    element.classList.toggle("leer", stand > daten.bote.leerAb);
  };
  return { lageBei, zeige };
}
