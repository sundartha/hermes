import { downgradeSubscription, keepPlan } from "../../../lib/api.js";
import { planName } from "../../../lib/plans.js";
import { verbinde } from "./auftrag.js";
import { gezeigterStand, zeigeStandNachAuftrag } from "./stand-anzeige.js";

const KUENDIGUNG_UNGESEHEN = Object.freeze({ text: "buchen.kuendigungNeu", gescheitert: false });

const giltSchon = ({ planSlug }) => ({ text: "buchen.giltSchon", gescheitert: false, werte: { tarif: planName(planSlug) } });

function verbindeHerabstufung(bereich) {
  const plan = bereich.dataset.herabstufung;
  const werte = { ziel: planName(plan) };
  const hinweisAufKuendigungSteht = () => !bereich.querySelector(".hebt-auf").hidden;
  verbinde(bereich.querySelector("button"), () => ({
    sende: () => downgradeSubscription({ plan, liftsCancellation: hinweisAufKuendigungSteht() }),
    erreicht: ({ scheduledChange }) => scheduledChange?.planSlug === plan,
    zeige: zeigeStandNachAuftrag,
    werte,
    texte: { erledigt: "buchen.herabVorgemerkt", gescheitert: "buchen.wechselGescheitert", ungewiss: "buchen.herabUngewiss" },
    grund(abo, code) {
      if (code === "cancellation_pending" && abo.cancelAt) return KUENDIGUNG_UNGESEHEN;
      if (abo.planSlug === plan) return giltSchon(abo);
      return code === "downgrade_not_possible" ? { text: "buchen.herabNichtMoeglich", gescheitert: true, werte } : null;
    },
  }));
}

function beimTarifBleiben() {
  const { planSlug: plan, scheduledChange } = gezeigterStand().subscription;
  const werte = { tarif: planName(plan), ziel: planName(scheduledChange.planSlug) };
  return {
    sende: () => keepPlan(plan),
    erreicht: (abo) => abo.planSlug === plan && !abo.scheduledChange && !abo.cancelAt,
    zeige: zeigeStandNachAuftrag,
    werte,
    texte: { erledigt: "buchen.wechselAufgehoben", gescheitert: "buchen.wechselGescheitert", ungewiss: "buchen.bleibenUngewiss" },
    grund(abo) {
      if (abo.planSlug !== plan) return giltSchon(abo);
      return abo.cancelAt && !abo.scheduledChange ? { text: "buchen.wechselAufgehobenGekuendigt", gescheitert: false, werte } : null;
    },
  };
}

for (const bereich of document.querySelectorAll("[data-herabstufung]")) verbindeHerabstufung(bereich);
verbinde(document.getElementById("beimTarifBleiben"), beimTarifBleiben);
