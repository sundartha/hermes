import { downgradeSubscription, fetchUpgradePreview, upgradeSubscription } from "../../lib/api.js";
import { verbinde } from "./auftrag.js";
import { zeigeStandNachAuftrag } from "./stand.js";

const STARTER_GILT_SCHON = Object.freeze({ text: "buchen.starterGiltSchon", gescheitert: false });
const NICHT_MOEGLICH = Object.freeze({ text: "buchen.starterNichtMoeglich", gescheitert: true });

const starterGilt = ({ planSlug }) => (planSlug === "starter" ? STARTER_GILT_SCHON : null);

async function bleibeOhneAbbuchungBeiPro() {
  const { amountCents, prorationDate } = await fetchUpgradePreview();
  if (amountCents !== 0) throw new Error("Bei Pro bleiben würde Geld kosten");
  await upgradeSubscription(prorationDate);
}

verbinde({
  knopfId: "zuStarter",
  sende: downgradeSubscription,
  erreicht: ({ scheduledChange }) => scheduledChange?.planSlug === "starter",
  zeige: zeigeStandNachAuftrag,
  texte: { erledigt: "buchen.starterVorgemerkt", gescheitert: "buchen.wechselGescheitert", ungewiss: "buchen.starterUngewiss" },
  grund: (abo, code) => starterGilt(abo) ?? (code === "downgrade_not_possible" ? NICHT_MOEGLICH : null),
});

verbinde({
  knopfId: "beiProBleiben",
  sende: bleibeOhneAbbuchungBeiPro,
  erreicht: ({ planSlug, scheduledChange }) => planSlug === "business" && !scheduledChange,
  zeige: zeigeStandNachAuftrag,
  texte: { erledigt: "buchen.wechselAufgehoben", gescheitert: "buchen.wechselGescheitert", ungewiss: "buchen.bleibenUngewiss" },
  grund: starterGilt,
});
