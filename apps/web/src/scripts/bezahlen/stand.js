import { ApiError, HTTP_CONFLICT, HTTP_UNAUTHORIZED, fetchSubscription } from "../../lib/api.js";

export async function standDesAbos() {
  try {
    const stand = await fetchSubscription();
    if (stand.subscription !== null) return { ansicht: "abo", stand };
    return { ansicht: "frei", angemeldet: true, email: stand.email, aboBeendet: stand.aboBeendet, betreiber: Boolean(stand.betreiber) };
  } catch (fehler) {
    if (!(fehler instanceof ApiError)) return { ansicht: "standFehlt" };
    if (fehler.status === HTTP_UNAUTHORIZED) return { ansicht: "frei", angemeldet: false };
    return { ansicht: fehler.status === HTTP_CONFLICT && fehler.code === "subscription_unclear" ? "unklar" : "standFehlt" };
  }
}
