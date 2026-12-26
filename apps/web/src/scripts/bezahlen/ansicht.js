import { ziehtUm } from "../umzug.js";
import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";
import { buchen } from "./buchen.js";
import { gemerkteAbsicht, vergissAbsicht, zeigeKuendigung } from "./kuendigen.js";
import { verbergeMeldung } from "./meldung.js";
import { anmeldeAdresse, gewaehlterTarif, zeigeAnsicht } from "./seite.js";
import { standDesAbos, zeigeStand, zeigeStandNachAuftrag } from "./stand.js";
import "./starter.js";
import "./wechsel.js";
import { merkeEinrichtung, nimmEinrichtungAusDerAdresse, nimmGemerkteEinrichtung, uebernimmZahlungsmittel } from "./zahlungsmittel.js";

async function zeigeBestehendesAbo() {
  const gefunden = await standDesAbos();
  zeigeStand(gefunden.ansicht === "frei" ? { ansicht: "unklar" } : gefunden);
}

const rueckkehr = new URLSearchParams(location.search);
let neueEinrichtung = null;

function verfaellt({ nachAnmeldung }, { angemeldet }) {
  const anmeldungAbgebrochen = angemeldet === false;
  return nachAnmeldung && (anmeldungAbgebrochen || gemerkteAbsicht().kuendigen);
}

function zeigeUndUebernimm(gefunden) {
  const einrichtung = neueEinrichtung;
  const abgemeldet = gefunden.angemeldet === false;
  if (gefunden.stand || abgemeldet) neueEinrichtung = null;
  if (abgemeldet) merkeEinrichtung(einrichtung);
  zeigeStandNachAuftrag(gefunden);
  if (gefunden.stand) return uebernimmZahlungsmittel(einrichtung);
}

function willKuendigen({ ansicht, angemeldet }) {
  const { kuendigen, nachAnmeldung } = gemerkteAbsicht();
  if (!kuendigen) return false;
  if (ansicht === "abo" || ansicht === "frei") vergissAbsicht();
  const anmeldungAbgebrochen = angemeldet === false && nachAnmeldung;
  return !anmeldungAbgebrochen;
}

function gehtVomKundenportalZurAnmeldung({ angemeldet }) {
  if (!gemerkteAbsicht().kundenportal) return false;
  vergissAbsicht();
  if (angemeldet !== false) return false;
  location.replace(anmeldeAdresse(gewaehlterTarif()));
  return true;
}

async function oeffne() {
  if (rueckkehr.get("sub") === "account_exists") return zeigeAnsicht("kontoVorhanden");
  verbergeMeldung();
  zeigeAnsicht("laden");
  const gemerkt = nimmGemerkteEinrichtung();
  neueEinrichtung ??= gemerkt;
  const gefunden = await standDesAbos();
  if (neueEinrichtung && verfaellt(neueEinrichtung, gefunden)) neueEinrichtung = null;
  if (neueEinrichtung) return zeigeUndUebernimm(gefunden);
  if (gehtVomKundenportalZurAnmeldung(gefunden)) return;
  if (willKuendigen(gefunden)) return zeigeKuendigung(gefunden);
  if (gefunden.ansicht !== "frei") return zeigeStand(gefunden);
  if (rueckkehr.get("card") === "error") return zeigeAnsicht("zahlungWirdGeprueft");
  document.getElementById("zahlungGescheitert").hidden = rueckkehr.get("sub") !== "failed";
  await buchen({ zeige: zeigeAnsicht, zeigeBestehendesAbo });
}

function starte() {
  neueEinrichtung = nimmEinrichtungAusDerAdresse();
  for (const knopf of document.querySelectorAll("[data-erneut]")) knopf.addEventListener("click", oeffne);
  beiRueckkehrAusZwischenspeicher(() => {
    const bestellungOffen = !document.getElementById("kauf").hidden;
    if (!bestellungOffen) oeffne();
  });
  oeffne();
}

if (!ziehtUm()) starte();
