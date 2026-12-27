import { abortUpgrade, upgradeSubscription } from "../../../lib/api.js";
import { erlaubeNeuesAngebot, nimmAngebotAn } from "./angebot.js";
import { bankGibtFrei } from "./bankfreigabe.js";
import { melde, verbergeMeldung } from "./meldung.js";
import { imAuftrag } from "./sperre.js";
import { zeigeStandNachAuftrag } from "./stand-anzeige.js";
import { standDesAbos } from "../../bezahlen/stand.js";

const ERLEDIGT = "done";
const LAEUFT = "processing";
const UNGEWISS = "ungewiss";
const NICHT_FREIGEGEBEN = "nicht_freigegeben";

const KUENDIGUNG_UNGESEHEN = "cancellation_pending";

const STARTER_BLEIBT = Object.freeze({
  preview_expired: { text: "buchen.proVorschauAlt" },
  [KUENDIGUNG_UNGESEHEN]: { text: "buchen.proStandNeu" },
  payment_failed: { text: "buchen.proNichtBezahlt", gescheitert: true },
  upgrade_rejected: { text: "buchen.proAbgelehnt", gescheitert: true },
  upgrade_not_possible: { text: "buchen.proNichtMoeglich", gescheitert: true },
  [NICHT_FREIGEGEBEN]: { text: "buchen.proNichtFreigegeben", gescheitert: true },
});

const ERSTE_NACHFRAGE_MS = 3000;
const LETZTE_NACHFRAGE_MS = 96_000;
const WARTEZEIT_WAECHST_UM = 2;

const istPro = ({ stand }) => stand?.subscription.planSlug === "business";

async function brichUnbezahltenWechselAb() {
  try {
    await imAuftrag(abortUpgrade);
    return NICHT_FREIGEGEBEN;
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return UNGEWISS;
  }
}

async function bestelle(angebot) {
  const { prorationDate, hebtKuendigungAuf: liftsCancellation } = angebot;
  let antwort;
  try {
    antwort = await imAuftrag(() => upgradeSubscription({ prorationDate, liftsCancellation }));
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
  if (angebot.hebtKuendigungAuf && gefunden.stand.subscription.cancelAt) {
    await bestelle(angebot);
    const frisch = await imAuftrag(standDesAbos);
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
  if (ausgang === KUENDIGUNG_UNGESEHEN && gefunden.stand?.subscription.cancelAt) return melde("buchen.kuendigungNeu");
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
  const gefunden = await imAuftrag(standDesAbos);
  if (istPro(gefunden)) return zeigePro(angebot, gefunden);
  zeigeOhnePro(ausgang, gefunden);
  if (ausgang === LAEUFT) frageNach(angebot);
}

document.getElementById("zuPro").addEventListener("click", wechsleZuPro);
