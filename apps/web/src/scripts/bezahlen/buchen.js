import { ApiError, HTTP_FORBIDDEN, HTTP_UNAUTHORIZED, confirmCheckoutReady, startCheckoutSession } from "../../lib/api.js";
import { fuelleText, t } from "../../lib/i18n.js";
import { ladeStripe, stripeAussehen } from "../../lib/stripe-laden.js";
import { fill, landNamen } from "../../lib/subscribe.js";
import { meldeFokusWieEinEigenesFeld } from "./benutzung.js";
import { fuehrtVomKaufWeg, nachAblehnung } from "./hindernisse.js";
import { bereiteFormularVor, melde } from "./kaufformular.js";
import { anmeldeAdresse, gewaehlterTarif, zeichneTarif } from "./seite.js";

const DAUERHAFT_ABGELEHNT = [HTTP_UNAUTHORIZED, HTTP_FORBIDDEN];

function betraege({ lineItems, total }) {
  const monat = lineItems.filter((posten) => posten.recurring);
  const setup = lineItems.filter((posten) => !posten.recurring);
  if (monat.length !== 1 || setup.length !== 1) return null;
  return { betragMonat: monat[0].total.amount, betragSetup: setup[0].total.amount, betragHeute: total.total.amount };
}

function trageEin(werte) {
  for (const [id, betrag] of Object.entries(werte)) document.getElementById(id).textContent = betrag;
}

function steuerZusatz({ tax, total }) {
  if (tax.status !== "ready") return t("buchen.steuerOffen");
  const steuer = total.taxExclusive.minorUnitsAmount + total.taxInclusive.minorUnitsAmount;
  return steuer > 0 ? t("buchen.steuerEnthalten") : "";
}

function trageKurzsatzEin({ plan, kontoEmail, werte: { betragMonat, betragSetup, betragHeute }, steuer }) {
  const schluessel = kontoEmail ? "buchen.kurzAngemeldet" : "buchen.kurz";
  fuelleText(document.getElementById("kurz"), schluessel, { tarif: plan.name, preis: betragMonat, setup: betragSetup, heute: betragHeute, steuer });
}

function trageNummernlandEin(nummernlaender) {
  fuelleText(document.getElementById("nummernland"), "buchen.nummernland", { laender: landNamen(nummernlaender) });
}

function trageTarifEin(plan) {
  zeichneTarif(plan);
  document.getElementById("menge").textContent = fill(t("buchen.menge"), { minuten: plan.includedMinutes });
  for (const verweis of document.querySelectorAll("[data-anmelden]")) verweis.href = anmeldeAdresse(plan);
}

const gezeigteBetraege = () => ["betragMonat", "betragSetup", "betragHeute"].map((id) => document.getElementById(id).textContent).join();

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

async function bestaetige(kauf, { name, email }, gezeigt) {
  const { actions, zeige } = kauf;
  if (name !== null) {
    const benannt = await actions.updateIndividualName(name);
    if (benannt.type === "error") return meldeAktuell(kauf, "kaufMeldung", benannt.error.message);
  }
  if (!zeige(actions.getSession())) return false;
  if (gezeigteBetraege() !== gezeigt) return melde("kaufMeldung", t("buchen.betragGeaendert"));
  const ergebnis = await actions.confirm({ email });
  if (ergebnis.type === "error") return meldeAktuell(kauf, "zahlungsHinweis", ergebnis.error.message);
  return true;
}

async function bezahle(kauf, angaben) {
  const { actions } = kauf;
  const gezeigt = gezeigteBetraege();
  const karte = await actions.validateElements();
  if (kauf.verworfen()) return false;
  if (karte.type === "error") return melde("zahlungsHinweis", karte.error.message);
  const ablehnung = await haltZustimmungFest(actions, { kasse: kauf.kasse, email: angaben.email, fassung: kauf.fassung() });
  if (kauf.verworfen()) return false;
  if (ablehnung) return nachAblehnung(ablehnung, { kauf, ansicht: kauf.ansicht, neueKasse: () => buchen(kauf.ansicht) });
  return bestaetige(kauf, angaben, gezeigt);
}

let verwerfeKasse = () => {};

async function zeigeBestellung(plan, sitzung, ansicht) {
  const { kasse, clientSecret, publishableKey, email, zustimmung, nummernlaender } = sitzung;
  const Stripe = await ladeStripe();
  const checkout = Stripe(publishableKey).initCheckoutElementsSdk({ clientSecret, elementsOptions: stripeAussehen() });
  const geladen = await checkout.loadActions();
  if (geladen.type !== "success") throw new Error(geladen.error.message);

  let zahlungsfeld = null;
  let verworfen = false;
  verwerfeKasse = () => {
    verworfen = true;
    zahlungsfeld?.destroy();
    zahlungsfeld = null;
  };
  const gibAuf = (grund) => {
    verwerfeKasse();
    ansicht.zeige(grund);
  };
  const zeige = (stand) => {
    if (verworfen) return false;
    const werte = betraege(stand);
    if (!werte) {
      trageEin({ betragMonat: "", betragSetup: "", betragHeute: "" });
      document.getElementById("tarifName").textContent = "";
      gibAuf("nichtMoeglich");
      return false;
    }
    trageEin(werte);
    trageKurzsatzEin({ plan, kontoEmail: email, werte, steuer: steuerZusatz(stand) });
    return true;
  };
  checkout.on("change", zeige);
  if (!zeige(geladen.actions.getSession())) return;

  let { fassung } = zustimmung;
  const kauf = {
    actions: geladen.actions,
    zeige,
    verworfen: () => verworfen,
    ansicht,
    kasse,
    fassung: () => fassung,
    merkeFassung: (neue) => {
      fassung = neue;
    },
  };
  bereiteFormularVor({ kontoEmail: email, zustimmungText: zustimmung.text, bezahle: (angaben) => bezahle(kauf, angaben) });
  trageNummernlandEin(nummernlaender);
  trageTarifEin(plan);
  ansicht.zeige("bestellung");
  zahlungsfeld = checkout.createPaymentElement({ wallets: { link: "never" } });
  zahlungsfeld.on("loaderror", ({ error }) => {
    console.error("[bezahlen]", error);
    gibAuf("zahlungLaedtNicht");
  });
  const ort = document.getElementById("zahlungsfeld");
  meldeFokusWieEinEigenesFeld(zahlungsfeld, ort);
  zahlungsfeld.mount(ort);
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
