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

export function zeigeZettel({ buehne, gastmahl }, { hoch, kipp, zeigt, senkt }, { stand, schluss }) {
  const offen = offenBei(zeigt, stand);
  const zu = 1 - offen;
  setzeSichtbar(gastmahl, offen);
  if (senkt) [buehne, gastmahl].forEach((element) => element.style.setProperty("--schluss", schluss.toFixed(DECKKRAFT_STELLEN)));
  if (senkt) buehne.style.setProperty("--zettel", offen.toFixed(DECKKRAFT_STELLEN));
  gastmahl.style.setProperty("transform", `translateY(${((senkt?.em ?? 0) * schluss - zu * hoch).toFixed(ZIFFERN)}em) rotate(${(daten.zettel.dreh + zu * kipp).toFixed(ZIFFERN)}deg)`);
}
