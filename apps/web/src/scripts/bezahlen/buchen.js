import { ApiError, HTTP_FORBIDDEN, HTTP_UNAUTHORIZED, confirmCheckoutReady, startCheckoutSession } from "../../lib/api.js";
import { applyStaticTranslations, fuelleText, t } from "../../lib/i18n.js";
import { ZAHLUNGSFELD_OPTIONEN, ladeStripe, stripeAussehen } from "../../lib/stripe-laden.js";
import { landNamen, ordnungszahl, talkTimeSentence } from "../../lib/subscribe.js";
import { zeigeApplePay } from "./apple-pay.js";
import { meldeFokusWieEinEigenesFeld } from "./benutzung.js";
import { bereiteGutscheinVor, zeigeGutschein } from "./gutschein.js";
import { fuehrtVomKaufWeg, nachAblehnung } from "./hindernisse.js";
import { bereiteFormularVor, istGesperrt, kaufLaeuft, melde } from "./kaufformular.js";
import { betraege } from "./preise.js";
import { gewaehlterTarif, setzeAnmeldeVerweise, zeichneTarif } from "./seite.js";

const DAUERHAFT_ABGELEHNT = [HTTP_UNAUTHORIZED, HTTP_FORBIDDEN];

const KEINE_BETRAEGE = Object.freeze({ betragMonat: "", betragSetup: "", betragHeute: "", danach: null });

function trageEin({ danach, ...heutige }) {
  for (const [id, betrag] of Object.entries(heutige)) document.getElementById(id).textContent = betrag;
  const monatszeile = document.getElementById("monatszeile");
  monatszeile.querySelector("dt").dataset.i18n = danach ? "buchen.ersterMonat" : "buchen.jedenMonat";
  applyStaticTranslations(monatszeile);
  const danachZeile = document.getElementById("danachZeile");
  if (danach) fuelleText(danachZeile.querySelector("dt"), "buchen.abMonat", { monat: ordnungszahl(danach.abMonat) });
  document.getElementById("betragDanach").textContent = danach?.betrag ?? "";
  danachZeile.hidden = !danach;
}

function steuerZusatz({ tax, total }) {
  if (tax.status !== "ready") return t("buchen.steuerOffen");
  const steuer = total.taxExclusive.minorUnitsAmount + total.taxInclusive.minorUnitsAmount;
  return steuer > 0 ? t("buchen.steuerEnthalten") : "";
}

function kurzsatzFuer(danach) {
  if (!danach) return "buchen.kurz";
  if (danach.rabattMonate === null) return "buchen.kurzDauerhaft";
  return danach.rabattMonate === 1 ? "buchen.kurzEinMonat" : "buchen.kurzMonate";
}

function trageKurzsatzEin({ plan, werte: { betragMonat, betragSetup, betragHeute, danach }, steuer }) {
  const spaeter = danach && { danach: danach.betrag, abMonat: ordnungszahl(danach.abMonat), monate: danach.rabattMonate };
  fuelleText(document.getElementById("kurz"), kurzsatzFuer(danach), { tarif: plan.name, preis: betragMonat, setup: betragSetup, heute: betragHeute, steuer, ...spaeter });
}

function trageNummernlandEin(nummernlaender) {
  fuelleText(document.getElementById("nummernland"), "buchen.nummernland", { laender: landNamen(nummernlaender) });
}

function trageTarifEin(plan) {
  zeichneTarif(plan);
  document.getElementById("menge").textContent = talkTimeSentence(plan);
  setzeAnmeldeVerweise();
}

async function haltZustimmungFest(actions, angaben) {
  let serverFehler = null;
  const ergebnis = await actions.runServerUpdate(async () => {
    try {
      const { bereit } = await confirmCheckoutReady(angaben);
      if (!bereit) throw new Error("checkout-bereit ohne bereit");
    } catch (fehler) {
      serverFehler = fehler;
      throw fehler;
    }
  });
  if (ergebnis.type !== "error") return null;
  const fehler = serverFehler ?? ergebnis.error;
  console.error("[bezahlen]", fehler);
  return fehler;
}

const meldeAktuell = (kauf, id, text) => !kauf.verworfen() && melde(id, text);

const ZAHLUNGSFELD = Object.freeze({
  pruefe: (actions) => actions.validateElements(),
  abgebrochen: () => false,
  bestaetige: (actions, angaben) => actions.confirm(angaben),
});

async function bestaetige(kauf, { angaben: { name, email }, gezeigt, zahlungsmittel }) {
  const { actions, zeige } = kauf;
  if (name !== null) {
    const benannt = await actions.updateIndividualName(name);
    if (benannt.type === "error") return meldeAktuell(kauf, "kaufMeldung", benannt.error.message);
  }
  if (!zeige(actions.getSession())) return false;
  if (kauf.gezeigterPreis() !== gezeigt) return melde("kaufMeldung", t("buchen.betragGeaendert"));
  if (zahlungsmittel.abgebrochen()) return false;
  const ergebnis = await zahlungsmittel.bestaetige(actions, { email });
  if (ergebnis.type === "error") return meldeAktuell(kauf, "zahlungsHinweis", ergebnis.error.message);
  return true;
}

async function bezahle(kauf, auftrag) {
  const { actions } = kauf;
  const { angaben, zahlungsmittel } = auftrag;
  await kauf.gutschein.fertig();
  if (kauf.verworfen()) return false;
  const pruefung = await zahlungsmittel.pruefe(actions);
  if (kauf.verworfen()) return false;
  if (pruefung.type === "error") return melde("zahlungsHinweis", pruefung.error.message);
  const ablehnung = await haltZustimmungFest(actions, { kasse: kauf.kasse, email: angaben.email, fassung: kauf.fassung() });
  if (kauf.verworfen()) return false;
  if (ablehnung) return nachAblehnung(ablehnung, { kauf, ansicht: kauf.ansicht, neueKasse: kauf.neueKasse });
  return bestaetige(kauf, auftrag);
}

function stelleZahlungsfeldHin(zahlungsfeld, laedtNicht) {
  zahlungsfeld.on("loaderror", ({ error }) => {
    console.error("[bezahlen]", error);
    laedtNicht();
  });
  const ort = document.getElementById("zahlungsfeld");
  meldeFokusWieEinEigenesFeld(zahlungsfeld, ort);
  zahlungsfeld.mount(ort);
}

let verwerfeKasse = () => {};

async function zeigeBestellung(plan, sitzung, ansicht) {
  const { kasse, clientSecret, publishableKey, email, zustimmung, nummernlaender } = sitzung;
  const Stripe = await ladeStripe();
  const checkout = Stripe(publishableKey).initCheckoutElementsSdk({ clientSecret, elementsOptions: stripeAussehen() });
  const geladen = await checkout.loadActions();
  if (geladen.type !== "success") throw new Error(geladen.error.message);

  let zahlungsfeld = null;
  let applePay = null;
  let verworfen = false;
  let gezeigt = KEINE_BETRAEGE;
  verwerfeKasse = () => {
    verworfen = true;
    zahlungsfeld?.destroy();
    zahlungsfeld = null;
    applePay?.knopf.verwirf();
    applePay = null;
  };
  const gibAuf = (grund) => {
    verwerfeKasse();
    ansicht.zeige(grund);
  };
  const stelleApplePayHin = () => {
    const bisher = applePay;
    applePay = null;
    const preis = kauf.gezeigterPreis();
    try {
      bisher?.knopf.verwirf();
      const knopf = zeigeApplePay({
        checkout,
        formular,
        gezeigt: preis,
        bezahle: (auftrag) => bezahle(kauf, auftrag),
        beiVeralteterBestaetigung: () => !istGesperrt() && meldeAktuell(kauf, "kaufMeldung", t("buchen.betragGeaendert")),
      });
      applePay = { knopf, preis };
    } catch (fehler) {
      console.error("[bezahlen]", fehler);
    }
  };
  const erneuereApplePayBeiNeuemBetrag = () => {
    if (applePay && !kaufLaeuft() && applePay.preis !== kauf.gezeigterPreis()) stelleApplePayHin();
  };
  const zeige = (stand) => {
    if (verworfen) return false;
    const werte = betraege(stand);
    if (!werte) {
      trageEin(KEINE_BETRAEGE);
      document.getElementById("tarifName").textContent = "";
      gibAuf("nichtMoeglich");
      return false;
    }
    trageEin(werte);
    gezeigt = werte;
    zeigeGutschein(stand);
    trageKurzsatzEin({ plan, werte, steuer: steuerZusatz(stand) });
    erneuereApplePayBeiNeuemBetrag();
    return true;
  };
  checkout.on("change", zeige);
  const { actions } = geladen;
  const istVerworfen = () => verworfen;
  const neueKasse = () => buchen(ansicht);
  const gutschein = bereiteGutscheinVor({ actions, neueKasse, verworfen: istVerworfen });
  await gutschein.loeseAusDerAdresseEin();
  if (!zeige(actions.getSession())) return;

  let { fassung } = zustimmung;
  const kauf = {
    actions,
    neueKasse,
    gutschein,
    zeige,
    gezeigterPreis: () => JSON.stringify(gezeigt),
    verworfen: istVerworfen,
    ansicht,
    kasse,
    fassung: () => fassung,
    merkeFassung: (neue) => {
      fassung = neue;
    },
  };
  const formular = bereiteFormularVor({
    kontoEmail: email,
    aboBeendet: Boolean(email) && email === ansicht.kontoMitBeendetemAbo,
    zustimmungText: zustimmung.text,
    bezahle: (angaben) => bezahle(kauf, { angaben, gezeigt: kauf.gezeigterPreis(), zahlungsmittel: ZAHLUNGSFELD }),
    nachKaufversuch: erneuereApplePayBeiNeuemBetrag,
    fokussiereApplePay: () => applePay?.knopf.fokussiere(),
  });
  trageNummernlandEin(nummernlaender);
  trageTarifEin(plan);
  ansicht.zeige("bestellung");
  zahlungsfeld = checkout.createPaymentElement(ZAHLUNGSFELD_OPTIONEN);
  stelleZahlungsfeldHin(zahlungsfeld, () => gibAuf("zahlungLaedtNicht"));
  stelleApplePayHin();
}

export async function buchen(ansicht) {
  verwerfeKasse();
  ansicht.zeige("laden");
  const plan = gewaehlterTarif();
  let sitzung;
  try {
    sitzung = await startCheckoutSession(plan.slug);
  } catch (fehler) {
    if (await fuehrtVomKaufWeg(fehler, ansicht)) return;
    console.error("[bezahlen]", fehler);
    const dauerhaft = fehler instanceof ApiError && DAUERHAFT_ABGELEHNT.includes(fehler.status);
    ansicht.zeige(dauerhaft ? "nichtMoeglich" : "zahlungLaedtNicht");
    return;
  }
  try {
    await zeigeBestellung(plan, sitzung, ansicht);
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    ansicht.zeige("zahlungLaedtNicht");
  }
}
