import daten from "../../lib/geschichte/ablauf.json";
import { ausklang, glatt, strecke } from "./rechnen.js";

const SICHTBAR_AB = 0.002;
const ZIFFERN = 2;
const DECKKRAFT_STELLEN = 3;

const setzeSichtbar = (element, anteil) => element.style.setProperty("visibility", anteil > SICHTBAR_AB ? "visible" : "hidden");
const blende = (element, wert) => element.style.setProperty("opacity", wert.toFixed(DECKKRAFT_STELLEN));

function offenBei(zeigt, stand) {
  return Math.max(...zeigt.map(([von, voll, leer, bis]) => ausklang(strecke(stand, von, voll)) * (1 - glatt(strecke(stand, leer, bis)))));
}

export function zeigeFenster({ "hermes-fenster": element, topfleiste }, { zeigt, raeumt }, stand) {
  const { weg, kipp } = daten.fenster;
  const zu = 1 - offenBei(zeigt, stand);
  setzeSichtbar(element, 1 - zu);
  element.style.setProperty("transform", `translateX(${(-zu * weg).toFixed(ZIFFERN)}%) rotate(${(zu * kipp).toFixed(ZIFFERN)}deg)`);
  blende(topfleiste, raeumt ? zu : 1);
}

const schlussBei = ({ senkt: [von, bis] }, stand) => glatt(strecke(stand, von, bis));

export const senkungBei = (zettel, stand) => (zettel.senkt ? zettel.senkt.at(-1) * schlussBei(zettel, stand) : 0);

export function zeigeZettel({ gastmahl, sonne }, zettel, stand) {
  const { hoch, kipp, blendet, zeigt } = zettel;
  const offen = offenBei(zeigt, stand);
  const zu = 1 - offen;
  setzeSichtbar(gastmahl, offen);
  if (zettel.senkt) gastmahl.style.setProperty("--schluss", schlussBei(zettel, stand).toFixed(DECKKRAFT_STELLEN));
  gastmahl.style.setProperty("transform", `translateY(${(senkungBei(zettel, stand) - zu * hoch).toFixed(ZIFFERN)}em) rotate(${(daten.zettel.dreh + zu * kipp).toFixed(ZIFFERN)}deg)`);
  blende(gastmahl, blendet ? offen : 1);
  blende(sonne, blendet ? zu : 1);
}
