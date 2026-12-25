import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";
import { buchen } from "./buchen.js";
import { gemerkteAbsicht, vergissAbsicht, zeigeKuendigung } from "./kuendigen.js";
import { verbergeMeldung } from "./meldung.js";
import { zeigeAnsicht } from "./seite.js";
import { standDesAbos, zeigeStand, zeigeStandNachAuftrag } from "./stand.js";
import "./starter.js";
import "./wechsel.js";
import { nimmEinrichtungAusDerAdresse, uebernimmZahlungsmittel } from "./zahlungsmittel.js";

async function zeigeBestehendesAbo() {
  const gefunden = await standDesAbos();
  zeigeStand(gefunden.ansicht === "frei" ? { ansicht: "unklar" } : gefunden);
}

const rueckkehr = new URLSearchParams(location.search);
let neueEinrichtung = nimmEinrichtungAusDerAdresse();

function zeigeUndUebernimm(gefunden) {
  zeigeStandNachAuftrag(gefunden);
  if (!gefunden.stand) return;
  const einrichtung = neueEinrichtung;
  neueEinrichtung = null;
  return uebernimmZahlungsmittel(einrichtung);
}

function willKuendigen({ ansicht, angemeldet }) {
  const { kuendigen, nachAnmeldung } = gemerkteAbsicht();
  if (!kuendigen) return false;
  if (ansicht === "abo" || ansicht === "frei") vergissAbsicht();
  const anmeldungAbgebrochen = angemeldet === false && nachAnmeldung;
  return !anmeldungAbgebrochen;
}

async function oeffne() {
  if (rueckkehr.get("sub") === "account_exists") return zeigeAnsicht("kontoVorhanden");
  verbergeMeldung();
  zeigeAnsicht("laden");
  const gefunden = await standDesAbos();
  if (neueEinrichtung) return zeigeUndUebernimm(gefunden);
  if (willKuendigen(gefunden)) return zeigeKuendigung(gefunden);
  if (gefunden.ansicht !== "frei") return zeigeStand(gefunden);
  if (rueckkehr.get("card") === "error") return zeigeAnsicht("zahlungWirdGeprueft");
  document.getElementById("zahlungGescheitert").hidden = rueckkehr.get("sub") !== "failed";
  await buchen({ zeige: zeigeAnsicht, zeigeBestehendesAbo });
}

for (const knopf of document.querySelectorAll("[data-erneut]")) knopf.addEventListener("click", oeffne);
beiRueckkehrAusZwischenspeicher(() => {
  const bestellungOffen = !document.getElementById("kauf").hidden;
  if (!bestellungOffen) oeffne();
});
oeffne();
