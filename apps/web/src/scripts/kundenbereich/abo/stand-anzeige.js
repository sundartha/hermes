import { LOGIN_URL } from "../../../lib/routes.js";
import { zeigeAnsicht } from "../../bezahlen/seite.js";
import { zeigeVerwaltung } from "./verwaltung.js";

let nachAuftrag = () => {};
export function beiAuftragsende(tue) {
  nachAuftrag = tue;
}
export const meldeAuftragsende = () => nachAuftrag();

let gezeigt = null;
export const gezeigterStand = () => gezeigt;

export function zeigeStand({ ansicht, stand }) {
  if (stand) {
    gezeigt = stand;
    zeigeVerwaltung(stand);
  }
  zeigeAnsicht(ansicht);
}

export function zeigeStandNachAuftrag(gefunden) {
  if (gefunden.angemeldet === false) return location.assign(LOGIN_URL);
  meldeAuftragsende();
  if (gefunden.ansicht !== "frei") return zeigeStand(gefunden);
  zeigeAnsicht("keinAbo");
}
