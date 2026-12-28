import daten from "../../lib/geschichte/ablauf.json";
import { ausklang, glatt, strecke } from "./rechnen.js";

const SICHTBAR_AB = 0.002;
const ZIFFERN = 2;
const DECKKRAFT_STELLEN = 3;
const KARTE_KOMMT_AB = 0.86;
const KARTE_WEG_BIS = 0.08;

const setzeSichtbar = (element, anteil) => element.style.setProperty("visibility", anteil > SICHTBAR_AB ? "visible" : "hidden");
const blende = (element, wert) => element.style.setProperty("opacity", wert.toFixed(DECKKRAFT_STELLEN));

export function offenBei(zeigt, stand) {
  return Math.max(...zeigt.map(([von, voll, leer, bis]) => ausklang(strecke(stand, von, voll)) * (1 - glatt(strecke(stand, leer, bis)))));
}

const kommtUndGeht = (anteil, start, ziel) => (ziel > start ? glatt(strecke(anteil, KARTE_KOMMT_AB, 1)) : glatt(strecke(anteil, 0, KARTE_WEG_BIS)));

export const kartenOffenBei = ({ zeigt }, stand, fahrt) => fahrt.direkt(stand, (halt) => offenBei(zeigt, halt), kommtUndGeht);

export function zeigeFenster({ "hermes-fenster": element, topfleiste }, { raeumt }, offen) {
  const { weg } = daten.fenster;
  const zu = 1 - offen;
  setzeSichtbar(element, 1 - zu);
  element.style.setProperty("transform", `translateX(${(-zu * weg).toFixed(ZIFFERN)}%)`);
  blende(topfleiste, raeumt ? zu : 1);
}

export const schlussBei = ({ senkt }, stand) => (senkt ? glatt(strecke(stand, senkt[0], senkt[1])) : 0);

export const senkungBei = (zettel, stand) => (zettel.senkt?.at(-1) ?? 0) * schlussBei(zettel, stand);

export function zeigeZettel({ buehne, gastmahl }, zettel, stand) {
  const { hoch, kipp, zeigt } = zettel;
  const offen = offenBei(zeigt, stand);
  const zu = 1 - offen;
  setzeSichtbar(gastmahl, offen);
  if (zettel.senkt) [buehne, gastmahl].forEach((element) => element.style.setProperty("--schluss", schlussBei(zettel, stand).toFixed(DECKKRAFT_STELLEN)));
  gastmahl.style.setProperty("transform", `translateY(${(senkungBei(zettel, stand) - zu * hoch).toFixed(ZIFFERN)}em) rotate(${(daten.zettel.dreh + zu * kipp).toFixed(ZIFFERN)}deg)`);
}
