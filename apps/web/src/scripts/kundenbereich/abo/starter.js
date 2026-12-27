import { downgradeSubscription, keepPro } from "../../../lib/api.js";
import { verbinde } from "./auftrag.js";
import { zeigeStandNachAuftrag } from "./stand-anzeige.js";

const STARTER_GILT_SCHON = Object.freeze({ text: "buchen.starterGiltSchon", gescheitert: false });
const NICHT_MOEGLICH = Object.freeze({ text: "buchen.starterNichtMoeglich", gescheitert: true });
const KUENDIGUNG_UNGESEHEN = Object.freeze({ text: "buchen.kuendigungNeu", gescheitert: false });
const KUENDIGUNG_BLEIBT = Object.freeze({ text: "buchen.wechselAufgehobenGekuendigt", gescheitert: false });

const starterGilt = ({ planSlug }) => (planSlug === "starter" ? STARTER_GILT_SCHON : null);
const starterIstVorgemerkt = ({ scheduledChange }) => scheduledChange?.planSlug === "starter";
const hinweisAufKuendigungSteht = () => !document.getElementById("aboStarterKuendigung").hidden;

function warumNichtStarter(abo, code) {
  if (code === "cancellation_pending" && abo.cancelAt) return KUENDIGUNG_UNGESEHEN;
  return starterGilt(abo) ?? (code === "downgrade_not_possible" ? NICHT_MOEGLICH : null);
}

verbinde({
  knopfId: "zuStarter",
  sende: () => downgradeSubscription(hinweisAufKuendigungSteht()),
  erreicht: starterIstVorgemerkt,
  zeige: zeigeStandNachAuftrag,
  texte: { erledigt: "buchen.starterVorgemerkt", gescheitert: "buchen.wechselGescheitert", ungewiss: "buchen.starterUngewiss" },
  grund: warumNichtStarter,
});

verbinde({
  knopfId: "beiProBleiben",
  sende: keepPro,
  erreicht: ({ planSlug, scheduledChange, cancelAt }) => planSlug === "business" && !scheduledChange && !cancelAt,
  zeige: zeigeStandNachAuftrag,
  texte: { erledigt: "buchen.wechselAufgehoben", gescheitert: "buchen.wechselGescheitert", ungewiss: "buchen.bleibenUngewiss" },
  grund: (abo) => starterGilt(abo) ?? (abo.cancelAt && !abo.scheduledChange ? KUENDIGUNG_BLEIBT : null),
});
