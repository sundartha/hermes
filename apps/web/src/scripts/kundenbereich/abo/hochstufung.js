import { abortUpgrade, upgradeSubscription } from "../../../lib/api.js";
import { planName } from "../../../lib/plans.js";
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

const TARIF_BLEIBT = Object.freeze({
  preview_expired: { text: "buchen.hochVorschauAlt" },
  call_in_progress: { text: "buchen.hochGespraechLaeuft" },
  [KUENDIGUNG_UNGESEHEN]: { text: "buchen.hochStandNeu" },
  payment_failed: { text: "buchen.hochNichtBezahlt", gescheitert: true },
  upgrade_rejected: { text: "buchen.hochAbgelehnt", gescheitert: true },
  upgrade_not_possible: { text: "buchen.hochNichtMoeglich", gescheitert: true },
  [NICHT_FREIGEGEBEN]: { text: "buchen.hochNichtFreigegeben", gescheitert: true },
});

const ERSTE_NACHFRAGE_MS = 3000;
const LETZTE_NACHFRAGE_MS = 96_000;
const WARTEZEIT_WAECHST_UM = 2;

const istErreicht = ({ ziel }, { stand }) => stand?.subscription.planSlug === ziel;

async function brichUnbezahltenWechselAb({ ziel }) {
  try {
    await imAuftrag(() => abortUpgrade(ziel));
    return NICHT_FREIGEGEBEN;
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return UNGEWISS;
  }
}

async function bestelle(angebot) {
  const { ziel, prorationDate, creditCents, hebtKuendigungAuf: liftsCancellation } = angebot;
  let antwort;
  try {
    antwort = await imAuftrag(() => upgradeSubscription({ plan: ziel, prorationDate, creditCents, liftsCancellation }));
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return Object.hasOwn(TARIF_BLEIBT, fehler.code ?? "") ? fehler.code : UNGEWISS;
  }
  if (antwort.status !== "requires_action") return antwort.status;
  const freigegeben = await bankGibtFrei(angebot.publishableKey, antwort.clientSecret);
  return freigegeben ? bestelle(angebot) : brichUnbezahltenWechselAb(angebot);
}

async function zeigeErreicht(angebot, gefunden) {
  let aktuell = gefunden;
  if (angebot.hebtKuendigungAuf && gefunden.stand.subscription.cancelAt) {
    await bestelle(angebot);
    const frisch = await imAuftrag(standDesAbos);
    if (istErreicht(angebot, frisch)) aktuell = frisch;
  }
  erlaubeNeuesAngebot();
  zeigeStandNachAuftrag(aktuell);
  const werte = { ziel: planName(angebot.ziel) };
  if (aktuell.stand.subscription.cancelAt) melde("buchen.hochGiltGekuendigt", { kontakt: true, werte });
  else melde("buchen.hochGilt", { werte });
}

function tarifNamen({ ziel, laufend }, { stand }) {
  const gilt = stand ? stand.subscription.planSlug : laufend;
  return { ziel: planName(ziel), tarif: planName(gilt) };
}

function zeigeNichtErreicht(angebot, ausgang, gefunden) {
  const werte = tarifNamen(angebot, gefunden);
  const tarifBleibt = TARIF_BLEIBT[ausgang];
  if (tarifBleibt) erlaubeNeuesAngebot();
  zeigeStandNachAuftrag(gefunden);
  if (gefunden.ansicht === "frei") return;
  if (ausgang === KUENDIGUNG_UNGESEHEN && gefunden.stand?.subscription.cancelAt) return melde("buchen.kuendigungNeu");
  if (tarifBleibt) return melde(tarifBleibt.text, { ...tarifBleibt, werte });
  if (ausgang === LAEUFT) return melde("buchen.hochLaeuft", { kontakt: true });
  if (ausgang === ERLEDIGT && !gefunden.stand) return melde("buchen.hochGilt", { kontakt: true, werte });
  melde("buchen.hochUngewiss", { gescheitert: true, werte });
}

function frageNach(angebot, wartezeit = ERSTE_NACHFRAGE_MS) {
  if (wartezeit > LETZTE_NACHFRAGE_MS) return;
  setTimeout(async () => {
    const gefunden = await standDesAbos();
    if (istErreicht(angebot, gefunden)) return zeigeErreicht(angebot, gefunden);
    frageNach(angebot, wartezeit * WARTEZEIT_WAECHST_UM);
  }, wartezeit);
}

async function wechsleZu(slug) {
  const angebot = nimmAngebotAn(slug);
  verbergeMeldung();
  const ausgang = await bestelle(angebot);
  const gefunden = await imAuftrag(standDesAbos);
  if (istErreicht(angebot, gefunden)) return zeigeErreicht(angebot, gefunden);
  zeigeNichtErreicht(angebot, ausgang, gefunden);
  if (ausgang === LAEUFT) frageNach(angebot);
}

for (const bereich of document.querySelectorAll("[data-hochstufung]")) {
  bereich.querySelector("button").addEventListener("click", () => wechsleZu(bereich.dataset.hochstufung));
}
