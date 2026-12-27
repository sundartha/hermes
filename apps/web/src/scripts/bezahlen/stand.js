import { ApiError, HTTP_CONFLICT, HTTP_UNAUTHORIZED, fetchSubscription } from "../../lib/api.js";
import { anmeldeAdresse, gewaehlterTarif, zeichneTarif, zeigeAnsicht } from "./seite.js";
import { zeigeVerwaltung } from "./verwaltung.js";

const BEZAHLSEITE = Object.freeze({ anmeldung: () => anmeldeAdresse(gewaehlterTarif()), nachAuftrag() {} });
let ort = BEZAHLSEITE;
export function verwalteAnAnderemOrt(anderer) {
  ort = anderer;
}
export const meldeAuftragsende = (gefunden) => ort.nachAuftrag(gefunden);

export async function standDesAbos() {
  try {
    const stand = await fetchSubscription();
    return stand.subscription === null ? { ansicht: "frei", angemeldet: true } : { ansicht: "abo", stand };
  } catch (fehler) {
    if (!(fehler instanceof ApiError)) return { ansicht: "standFehlt" };
    if (fehler.status === HTTP_UNAUTHORIZED) return { ansicht: "frei", angemeldet: false };
    return { ansicht: fehler.status === HTTP_CONFLICT && fehler.code === "subscription_unclear" ? "unklar" : "standFehlt" };
  }
}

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
  if (gefunden.angemeldet === false) return location.assign(ort.anmeldung());
  meldeAuftragsende(gefunden);
  if (gefunden.ansicht !== "frei") return zeigeStand(gefunden);
  zeichneTarif(null);
  zeigeAnsicht("keinAbo");
}
