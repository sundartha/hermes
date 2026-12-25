import { downgradeSubscription, upgradeSubscription } from "../../lib/api.js";
import { ladeStripe } from "../../lib/stripe-laden.js";
import { erlaubeNeuesAngebot, nimmAngebotAn } from "./angebot.js";
import { melde, verbergeMeldung } from "./meldung.js";
import { standDesAbos, zeigeStandNachAuftrag } from "./stand.js";

const ERLEDIGT = "done";
const LAEUFT = "processing";
const UNGEWISS = "ungewiss";
const NICHT_FREIGEGEBEN = "nicht_freigegeben";

const STARTER_BLEIBT = Object.freeze({
  preview_expired: { text: "buchen.proVorschauAlt" },
  payment_failed: { text: "buchen.proNichtBezahlt", gescheitert: true },
  upgrade_rejected: { text: "buchen.proAbgelehnt", gescheitert: true },
  upgrade_not_possible: { text: "buchen.proNichtMoeglich", gescheitert: true },
  [NICHT_FREIGEGEBEN]: { text: "buchen.proNichtFreigegeben", gescheitert: true },
});

const ERSTE_NACHFRAGE_MS = 3000;
const LETZTE_NACHFRAGE_MS = 96_000;
const WARTEZEIT_WAECHST_UM = 2;

const istPro = ({ stand }) => stand?.subscription.planSlug === "business";
const istStarter = ({ stand }) => stand?.subscription.planSlug === "starter";

async function bankGibtFrei(publishableKey, clientSecret) {
  try {
    const Stripe = await ladeStripe();
    const { error } = await Stripe(publishableKey).handleNextAction({ clientSecret });
    if (error) console.error("[bezahlen]", error);
    return !error;
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return false;
  }
}

async function brichUnbezahltenWechselAb() {
  if (!istStarter(await standDesAbos())) return UNGEWISS;
  try {
    await downgradeSubscription();
  } catch (fehler) {
    const nichtsOffen = fehler.code === "already_on_plan";
    if (!nichtsOffen) {
      console.error("[bezahlen]", fehler);
      return UNGEWISS;
    }
  }
  return NICHT_FREIGEGEBEN;
}

async function bestelle(angebot) {
  let antwort;
  try {
    antwort = await upgradeSubscription(angebot.prorationDate);
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return Object.hasOwn(STARTER_BLEIBT, fehler.code ?? "") ? fehler.code : UNGEWISS;
  }
  if (antwort.status !== "requires_action") return antwort.status;
  const freigegeben = await bankGibtFrei(angebot.publishableKey, antwort.clientSecret);
  return freigegeben ? bestelle(angebot) : brichUnbezahltenWechselAb();
}

async function zeigePro(angebot, gefunden) {
  let aktuell = gefunden;
  if (gefunden.stand.subscription.cancelAt) {
    await bestelle(angebot);
    const frisch = await standDesAbos();
    if (istPro(frisch)) aktuell = frisch;
  }
  zeigeStandNachAuftrag(aktuell);
  if (aktuell.stand.subscription.cancelAt) melde("buchen.proGiltGekuendigt", { kontakt: true });
  else melde("buchen.proGilt");
}

function zeigeOhnePro(ausgang, gefunden) {
  const starterBleibt = STARTER_BLEIBT[ausgang];
  if (starterBleibt) erlaubeNeuesAngebot();
  zeigeStandNachAuftrag(gefunden);
  if (gefunden.ansicht === "frei") return;
  if (starterBleibt) return melde(starterBleibt.text, starterBleibt);
  if (ausgang === LAEUFT) return melde("buchen.proLaeuft", { kontakt: true });
  if (ausgang === ERLEDIGT && !gefunden.stand) return melde("buchen.proGilt", { kontakt: true });
  melde("buchen.proUngewiss", { gescheitert: true });
}

function frageNach(angebot, wartezeit = ERSTE_NACHFRAGE_MS) {
  if (wartezeit > LETZTE_NACHFRAGE_MS) return;
  setTimeout(async () => {
    const gefunden = await standDesAbos();
    if (istPro(gefunden)) return zeigePro(angebot, gefunden);
    frageNach(angebot, wartezeit * WARTEZEIT_WAECHST_UM);
  }, wartezeit);
}

async function wechsleZuPro() {
  const angebot = nimmAngebotAn();
  verbergeMeldung();
  const ausgang = await bestelle(angebot);
  const gefunden = await standDesAbos();
  if (istPro(gefunden)) return zeigePro(angebot, gefunden);
  zeigeOhnePro(ausgang, gefunden);
  if (ausgang === LAEUFT) frageNach(angebot);
}

document.getElementById("zuPro").addEventListener("click", wechsleZuPro);
