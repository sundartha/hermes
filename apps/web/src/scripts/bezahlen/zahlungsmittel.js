import { HTTP_UNAUTHORIZED, confirmPaymentMethod, startPaymentMethodSetup } from "../../lib/api.js";
import { ladeStripe, stripeAussehen } from "../../lib/stripe-laden.js";
import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";
import { bankGibtFrei } from "./bankfreigabe.js";
import { meldeFokusWieEinEigenesFeld } from "./benutzung.js";
import { ANGEKUENDIGT, adresseOhneRueckkehr, merkeEinrichtung } from "./einrichtung.js";
import { melde, verbergeMeldung } from "./meldung.js";
import { imAuftrag } from "./sperre.js";
import { gezeigterStand, meldeAuftragsende, standDesAbos, zeigeStandNachAuftrag } from "./stand.js";

const NICHT_FREIGEGEBEN = "nicht_freigegeben";
const ZAHLUNG_GESCHEITERT = ["payment_failed", NICHT_FREIGEGEBEN];
const ZAHLUNG_UNGEWISS = "zahlung_ungewiss";
const GESPEICHERT = ["done", "processing", ZAHLUNG_UNGEWISS, ...ZAHLUNG_GESCHEITERT];
const ABGEMELDET = "abgemeldet";

const element = (id) => document.getElementById(id);

const knoepfeZumAendern = ["mittelAendern", "offenMittelAendern"].map(element);

let versuchOffen = null;
let feld = null;
let speichert = false;
export const speichertGerade = () => speichert;

function zeigeKnoepfeZumAendern(sichtbar) {
  for (const knopf of knoepfeZumAendern) knopf.hidden = !sichtbar;
}

function schliesseFeld() {
  feld?.zahlungsfeld.destroy();
  feld = null;
  versuchOffen = null;
  speichert = false;
  element("aboMittelNeu").hidden = true;
  zeigeKnoepfeZumAendern(true);
}

export function gibUngespeichertesFeldAuf() {
  if (versuchOffen && !speichert) schliesseFeld();
}

const faelligeCents = ({ invoices }) => invoices.reduce((summe, { dueCents }) => summe + (dueCents ?? 0), 0);

async function beauftrage(einrichtung, publishableKey) {
  let antwort;
  try {
    antwort = await imAuftrag(() => confirmPaymentMethod(einrichtung));
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return fehler.status === HTTP_UNAUTHORIZED ? ABGEMELDET : fehler.code;
  }
  if (antwort.status !== "requires_action") return antwort.status;
  const freigegeben = await bankGibtFrei(publishableKey, antwort.clientSecret);
  if (!freigegeben) return NICHT_FREIGEGEBEN;
  const ausgang = await beauftrage(einrichtung, publishableKey);
  return GESPEICHERT.includes(ausgang) ? ausgang : ZAHLUNG_UNGEWISS;
}

const istAnderes = (neu, alt) => neu?.id !== alt?.id;

function meldeNichtGespeichert(ausgang, stand) {
  if (!stand) return melde("buchen.mittelUngewiss", { kontakt: true });
  if (ausgang === "amount_not_announced" && faelligeCents(stand) > 0) return melde("buchen.mittelBetragNeu", { gescheitert: true, kontakt: false });
  melde("buchen.mittelGescheitert", { gescheitert: true });
}

function meldeAusgang(ausgang, stand, bisher) {
  const gespeichert = GESPEICHERT.includes(ausgang) || (stand && istAnderes(stand.paymentMethod, bisher));
  if (!gespeichert) return meldeNichtGespeichert(ausgang, stand);
  if (stand && stand.subscription.zustand !== "zahlung_offen") return melde("buchen.mittelGespeichert");
  if (ZAHLUNG_GESCHEITERT.includes(ausgang)) return melde("buchen.mittelOhneZahlung", { gescheitert: true });
  if (ausgang === "processing") return melde("buchen.mittelZahlungLaeuft", { kontakt: true });
  if (stand) return melde("buchen.mittelZahlungUngewiss", { kontakt: true });
  melde("buchen.mittelGespeichert");
}

export async function uebernimmZahlungsmittel(einrichtung) {
  const { paymentMethod: bisher, publishableKey } = gezeigterStand();
  schliesseFeld();
  zeigeKnoepfeZumAendern(false);
  element("aboMittelLaeuft").hidden = false;
  const ausgang = await beauftrage(einrichtung, publishableKey);
  const gefunden = await imAuftrag(standDesAbos);
  element("aboMittelLaeuft").hidden = true;
  zeigeKnoepfeZumAendern(true);
  if (ausgang === ABGEMELDET && gefunden.angemeldet === false) merkeEinrichtung(einrichtung);
  zeigeStandNachAuftrag(gefunden);
  if (gefunden.ansicht !== "frei") meldeAusgang(ausgang, gefunden.stand, bisher);
}

async function gibFeldAuf(versuch, fehler) {
  console.error("[bezahlen]", fehler);
  if (versuch !== versuchOffen) return;
  schliesseFeld();
  const gefunden = await imAuftrag(standDesAbos);
  zeigeStandNachAuftrag(gefunden);
  if (gefunden.ansicht !== "frei") melde("buchen.zahlungLaedtNicht", { gescheitert: true });
}

async function ladeFeld(versuch) {
  const [Stripe, { clientSecret }] = await Promise.all([ladeStripe(), startPaymentMethodSetup()]);
  if (versuch !== versuchOffen) return;
  const stripe = Stripe(gezeigterStand().publishableKey);
  const elements = stripe.elements({ clientSecret, ...stripeAussehen() });
  const zahlungsfeld = elements.create("payment", { wallets: { link: "never" } });
  feld = { stripe, elements, zahlungsfeld };
  zahlungsfeld.on("loaderror", ({ error }) => gibFeldAuf(versuch, error));
  const ort = element("mittelfeld");
  meldeFokusWieEinEigenesFeld(zahlungsfeld, ort);
  zahlungsfeld.mount(ort);
  element("mittelSpeichern").disabled = false;
}

async function oeffneFeld() {
  if (versuchOffen) return;
  const versuch = Symbol("Zahlungsmittel ändern");
  versuchOffen = versuch;
  verbergeMeldung();
  element("mittelHinweis").textContent = "";
  element("mittelSpeichern").disabled = true;
  zeigeKnoepfeZumAendern(false);
  const bereich = element("aboMittelNeu");
  bereich.hidden = false;
  bereich.focus();
  bereich.scrollIntoView({ block: "nearest" });
  try {
    await ladeFeld(versuch);
  } catch (fehler) {
    await gibFeldAuf(versuch, fehler);
  }
}

async function richteEin({ stripe, elements }, announcedCents) {
  try {
    return await stripe.confirmSetup({ elements, confirmParams: { return_url: rueckkehrAdresse(announcedCents) }, redirect: "if_required" });
  } catch (error) {
    return { error };
  }
}

function rueckkehrAdresse(announcedCents) {
  const adresse = adresseOhneRueckkehr();
  adresse.searchParams.set(ANGEKUENDIGT, announcedCents);
  adresse.hash = "";
  return adresse.href;
}

async function speichere() {
  const versuch = versuchOffen;
  const announcedCents = faelligeCents(gezeigterStand());
  element("mittelSpeichern").disabled = true;
  element("mittelHinweis").textContent = "";
  speichert = true;
  const { error, setupIntent } = await richteEin(feld, announcedCents);
  if (versuch !== versuchOffen) return;
  if (!error) return uebernimmZahlungsmittel({ setupIntentId: setupIntent.id, announcedCents });
  console.error("[bezahlen]", error);
  speichert = false;
  meldeAuftragsende();
  element("mittelHinweis").textContent = error.message;
  element("mittelSpeichern").disabled = false;
}

for (const knopf of knoepfeZumAendern) knopf.addEventListener("click", oeffneFeld);
element("mittelSpeichern").addEventListener("click", speichere);
element("mittelAbbrechen").addEventListener("click", () => {
  schliesseFeld();
  element("mittelAendern").focus();
});
beiRueckkehrAusZwischenspeicher(schliesseFeld);
