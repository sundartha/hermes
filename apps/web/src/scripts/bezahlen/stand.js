import { ApiError, HTTP_CONFLICT, HTTP_UNAUTHORIZED, fetchSubscription } from "../../lib/api.js";
import { anmeldeAdresse, gewaehlterTarif, zeichneTarif, zeigeAnsicht } from "./seite.js";
import { zeigeVerwaltung } from "./verwaltung.js";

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
  if (gefunden.ansicht !== "frei") return zeigeStand(gefunden);
  if (!gefunden.angemeldet) return location.assign(anmeldeAdresse(gewaehlterTarif()));
  zeichneTarif(null);
  zeigeAnsicht("keinAbo");
}
