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

async function zeigeBestehendesAbo() {
  const stand = await standDesAbos();
  zeigeAnsicht(stand === "frei" ? "unklar" : stand);
}

const rueckkehr = new URLSearchParams(location.search);

async function oeffne() {
  if (rueckkehr.get("sub") === "account_exists") return zeigeAnsicht("kontoVorhanden");
  zeigeAnsicht("laden");
  const stand = await standDesAbos();
  if (stand !== "frei") return zeigeAnsicht(stand);
  if (rueckkehr.get("card") === "error") return zeigeAnsicht("zahlungWirdGeprueft");
  document.getElementById("zahlungGescheitert").hidden = rueckkehr.get("sub") !== "failed";
  await buchen({ zeige: zeigeAnsicht, zeigeBestehendesAbo });
}

for (const knopf of document.querySelectorAll("[data-erneut]")) knopf.addEventListener("click", oeffne);
oeffne();
