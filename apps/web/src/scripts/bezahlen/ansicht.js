import { ApiError, HTTP_CONFLICT, HTTP_UNAUTHORIZED, fetchSubscription } from "../../lib/api.js";
import { buchen } from "./buchen.js";
import { zeigeAnsicht } from "./seite.js";
import { zeigeVerwaltung } from "./verwaltung.js";

async function standDesAbos() {
  try {
    const stand = await fetchSubscription();
    return stand.subscription === null ? { ansicht: "frei" } : { ansicht: "abo", stand };
  } catch (fehler) {
    if (!(fehler instanceof ApiError)) return { ansicht: "standFehlt" };
    if (fehler.status === HTTP_UNAUTHORIZED) return { ansicht: "frei" };
    return { ansicht: fehler.status === HTTP_CONFLICT && fehler.code === "subscription_unclear" ? "unklar" : "standFehlt" };
  }
}

function zeigeStand({ ansicht, stand }) {
  if (stand) zeigeVerwaltung(stand);
  zeigeAnsicht(ansicht);
}

async function zeigeBestehendesAbo() {
  const gefunden = await standDesAbos();
  zeigeStand(gefunden.ansicht === "frei" ? { ansicht: "unklar" } : gefunden);
}

const rueckkehr = new URLSearchParams(location.search);

async function oeffne() {
  if (rueckkehr.get("sub") === "account_exists") return zeigeAnsicht("kontoVorhanden");
  zeigeAnsicht("laden");
  const gefunden = await standDesAbos();
  if (gefunden.ansicht !== "frei") return zeigeStand(gefunden);
  if (rueckkehr.get("card") === "error") return zeigeAnsicht("zahlungWirdGeprueft");
  document.getElementById("zahlungGescheitert").hidden = rueckkehr.get("sub") !== "failed";
  await buchen({ zeige: zeigeAnsicht, zeigeBestehendesAbo });
}

for (const knopf of document.querySelectorAll("[data-erneut]")) knopf.addEventListener("click", oeffne);
oeffne();
