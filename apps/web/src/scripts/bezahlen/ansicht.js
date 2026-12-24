import { ApiError, HTTP_CONFLICT, HTTP_UNAUTHORIZED, fetchSubscription } from "../../lib/api.js";
import { buchen } from "./buchen.js";

function zeigeAnsicht(name) {
  for (const block of document.querySelectorAll("[data-ansicht]")) block.hidden = block.dataset.ansicht !== name;
}

async function standDesAbos() {
  try {
    const { subscription } = await fetchSubscription();
    return subscription === null ? "frei" : "schonAbo";
  } catch (fehler) {
    if (!(fehler instanceof ApiError)) return "standFehlt";
    if (fehler.status === HTTP_UNAUTHORIZED) return "frei";
    return fehler.status === HTTP_CONFLICT && fehler.code === "subscription_unclear" ? "unklar" : "standFehlt";
  }
}

async function oeffne() {
  zeigeAnsicht("laden");
  const stand = await standDesAbos();
  if (stand === "frei") await buchen(zeigeAnsicht);
  else zeigeAnsicht(stand);
}

document.getElementById("erneut").addEventListener("click", oeffne);
oeffne();
