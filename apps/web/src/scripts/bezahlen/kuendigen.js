import { BILLING_PORTAL_CANCEL_PATH, BILLING_PORTAL_PATH, cancelSubscription, resumeSubscription } from "../../lib/api.js";
import { clearCancelIntent, intentStorage, pendingCancelIntent, rememberCancelIntent } from "../../lib/cancel-intent.js";
import { verbinde } from "./auftrag.js";
import { verbergeMeldung } from "./meldung.js";
import { anmeldeAdresse, gewaehlterTarif, zeichneTarif, zeigeAnsicht } from "./seite.js";
import { zeigeStand, zeigeStandNachAuftrag } from "./stand.js";

const element = (id) => document.getElementById(id);

export function gemerkteAbsicht() {
  const { pending, viaLogin, target } = pendingCancelIntent({ hash: location.hash, storage: intentStorage(), now: Date.now() });
  return {
    kuendigen: pending && target === BILLING_PORTAL_CANCEL_PATH,
    kundenportal: !viaLogin && target === BILLING_PORTAL_PATH,
    nachAnmeldung: viaLogin,
  };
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
  zeige: zeigeKuendigung,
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
element("kuendigenAnmelden").addEventListener("click", () => rememberCancelIntent(intentStorage(), Date.now(), BILLING_PORTAL_CANCEL_PATH));
