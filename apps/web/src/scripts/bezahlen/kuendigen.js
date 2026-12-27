import { cancelSubscription, resumeSubscription } from "../../lib/api.js";
import { clearCancelIntent, intentStorage, pendingIntent, rememberCancelIntent } from "../../lib/cancel-intent.js";
import { verbinde } from "./auftrag.js";
import { verbergeMeldung } from "./meldung.js";
import { anmeldeAdresse, gewaehlterTarif, zeichneTarif, zeigeAnsicht } from "./seite.js";
import { meldeAuftragsende, zeigeStand, zeigeStandNachAuftrag } from "./stand.js";

const element = (id) => document.getElementById(id);

export function gemerkteAbsicht() {
  const { cancel, portal, viaLogin } = pendingIntent({ hash: location.hash, storage: intentStorage(), now: Date.now() });
  return { kuendigen: cancel, kundenportal: portal, nachAnmeldung: viaLogin };
}

export const vergissAbsicht = () => clearCancelIntent(intentStorage());

function oeffneBereich() {
  const bereich = element("aboKuendigung");
  bereich.hidden = false;
  bereich.focus();
  bereich.scrollIntoView({ block: "nearest" });
}

export function zeigeKuendigung({ ansicht, stand, angemeldet }) {
  if (ansicht === "frei") {
    zeichneTarif(null);
    element("kuendigenAnmelden").href = anmeldeAdresse(gewaehlterTarif());
    zeigeAnsicht(angemeldet ? "keinAbo" : "kuendigenAnmelden");
    return;
  }
  zeigeStand({ ansicht, stand });
  if (stand && !stand.subscription.cancelAt) oeffneBereich();
}

const KUENDIGEN = {
  knopfId: "jetztKuendigen",
  sende: cancelSubscription,
  erreicht: ({ cancelAt }) => Boolean(cancelAt),
  zeige(gefunden) {
    meldeAuftragsende(gefunden);
    zeigeKuendigung(gefunden);
  },
  texte: { erledigt: "buchen.kuendigungGespeichert", gescheitert: "buchen.kuendigungGescheitert", ungewiss: "buchen.kuendigungUngewiss" },
};

const ZURUECKNEHMEN = {
  knopfId: "zuruecknehmen",
  sende: resumeSubscription,
  erreicht: ({ cancelAt }) => !cancelAt,
  zeige: zeigeStandNachAuftrag,
  texte: { erledigt: "buchen.ruecknahmeGespeichert", gescheitert: "buchen.ruecknahmeGescheitert", ungewiss: "buchen.ruecknahmeUngewiss" },
};

element("aboKuendigenOeffnen").addEventListener("click", () => {
  verbergeMeldung();
  oeffneBereich();
});
verbinde(KUENDIGEN);
verbinde(ZURUECKNEHMEN);
element("kuendigenAnmelden").addEventListener("click", () => rememberCancelIntent(intentStorage(), Date.now()));
