import { cancelSubscription, resumeSubscription } from "../../../lib/api.js";
import { CANCEL_HASH, rememberWindow } from "../../../lib/window-intent.js";
import { verbinde } from "./auftrag.js";
import { verbergeMeldung } from "./meldung.js";
import { zeigeStandNachAuftrag } from "./stand-anzeige.js";

const element = (id) => document.getElementById(id);

function oeffneBereich() {
  const bereich = element("aboKuendigung");
  bereich.hidden = false;
  bereich.focus();
  bereich.scrollIntoView({ block: "nearest" });
}

export function oeffneKuendigung({ subscription }) {
  if (!subscription.cancelAt) oeffneBereich();
}

const KUENDIGEN = {
  sende: cancelSubscription,
  erreicht: ({ cancelAt }) => Boolean(cancelAt),
  zeige(gefunden) {
    if (gefunden.angemeldet === false) rememberWindow(CANCEL_HASH);
    zeigeStandNachAuftrag(gefunden);
    if (gefunden.stand) oeffneKuendigung(gefunden.stand);
  },
  texte: { erledigt: "buchen.kuendigungGespeichert", gescheitert: "buchen.kuendigungGescheitert", ungewiss: "buchen.kuendigungUngewiss" },
};

const ZURUECKNEHMEN = {
  sende: resumeSubscription,
  erreicht: ({ cancelAt }) => !cancelAt,
  zeige: zeigeStandNachAuftrag,
  texte: { erledigt: "buchen.ruecknahmeGespeichert", gescheitert: "buchen.ruecknahmeGescheitert", ungewiss: "buchen.ruecknahmeUngewiss" },
};

element("aboKuendigenOeffnen").addEventListener("click", () => {
  verbergeMeldung();
  oeffneBereich();
});
verbinde(element("jetztKuendigen"), () => KUENDIGEN);
verbinde(element("zuruecknehmen"), () => ZURUECKNEHMEN);
