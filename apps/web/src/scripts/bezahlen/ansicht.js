import { ACCOUNT_PATH } from "../../lib/routes.js";
import { SUBSCRIPTION_HASH, forgetWindow, windowFor } from "../../lib/window-intent.js";
import { ziehtUm } from "../umzug.js";
import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";
import { buchen } from "./buchen.js";
import { kommtVomZahlungsdienst, vergissEinrichtung } from "./einrichtung.js";
import { bestellungLaeuftAuf, sperre } from "./kaufformular.js";
import { bereiteKontowechselVor, vergissKontowechsel } from "./kontowechsel.js";
import { uebernimmSpracheAusDerAdresse, zeigeAnsicht } from "./seite.js";
import { standDesAbos } from "./stand.js";

const zumAbo = () => location.replace(`${ACCOUNT_PATH}${SUBSCRIPTION_HASH}`);

async function zeigeBestehendesAbo() {
  const { ansicht } = await standDesAbos();
  if (ansicht === "abo") return zumAbo();
  zeigeAnsicht(ansicht === "frei" ? "unklar" : ansicht);
}

const rueckkehr = new URLSearchParams(location.search);

async function oeffne(bekannterStand) {
  if (rueckkehr.get("sub") === "account_exists") return zeigeAnsicht("kontoVorhanden");
  zeigeAnsicht("laden");
  const { ansicht, betreiber, aboBeendet, email } = bekannterStand ?? (await standDesAbos());
  document.getElementById("wuenscheLink").hidden = !betreiber;
  if (ansicht === "abo") return zumAbo();
  if (ansicht !== "frei") return zeigeAnsicht(ansicht);
  forgetWindow();
  vergissEinrichtung();
  document.getElementById("zahlungGescheitert").hidden = rueckkehr.get("sub") !== "failed";
  await buchen({ zeige: zeigeAnsicht, zeigeBestehendesAbo, kontoMitBeendetemAbo: aboBeendet ? email : null });
}

let letztePruefung = null;

async function pruefeKonto() {
  const pruefung = Symbol("Kontopruefung");
  letztePruefung = pruefung;
  const kontozeile = document.getElementById("konto");
  kontozeile.hidden = true;
  sperre("kontopruefung", true);
  const stand = await standDesAbos();
  if (pruefung !== letztePruefung) return;
  sperre("kontopruefung", false);
  if (stand.ansicht === "frei" && stand.email === bestellungLaeuftAuf()) kontozeile.hidden = false;
  else await oeffne(stand);
}

function gehoertInDenKundenbereich() {
  if (!windowFor(location.hash) && !kommtVomZahlungsdienst()) return false;
  location.replace(`${ACCOUNT_PATH}${location.search}${location.hash}`);
  return true;
}

function starte() {
  for (const knopf of document.querySelectorAll("[data-erneut]")) knopf.addEventListener("click", () => oeffne());
  bereiteKontowechselVor();
  beiRueckkehrAusZwischenspeicher(() => {
    vergissKontowechsel();
    const bestellungOffen = !document.getElementById("kauf").hidden;
    if (!bestellungOffen) oeffne();
    else if (bestellungLaeuftAuf()) pruefeKonto();
  });
  oeffne();
}

if (!ziehtUm()) {
  uebernimmSpracheAusDerAdresse();
  if (!gehoertInDenKundenbereich()) starte();
}
