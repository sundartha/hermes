import { ApiError, HTTP_FORBIDDEN, HTTP_UNAUTHORIZED, confirmCheckoutReady, startCheckoutSession } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { PLAN_CATALOG } from "../../lib/plans.js";
import { ladeStripe } from "../../lib/stripe-laden.js";
import { fuehrtVomKaufWeg, nachAblehnung } from "./hindernisse.js";
import { bereiteFormularVor, melde } from "./kaufformular.js";

const STANDARD_TARIF = "business";
const DAUERHAFT_ABGELEHNT = [HTTP_UNAUTHORIZED, HTTP_FORBIDDEN];

function gewaehlterTarif() {
  const slug = new URLSearchParams(location.search).get("tarif");
  const finde = (gesucht) => PLAN_CATALOG.find((plan) => plan.slug === gesucht);
  return finde(slug) ?? finde(STANDARD_TARIF);
}

function betraege({ lineItems, total }) {
  const monat = lineItems.filter((posten) => posten.recurring);
  const setup = lineItems.filter((posten) => !posten.recurring);
  if (monat.length !== 1 || setup.length !== 1) return null;
  return { betragMonat: monat[0].total.amount, betragSetup: setup[0].total.amount, betragHeute: total.total.amount };
}

function trageEin(werte) {
  for (const [id, betrag] of Object.entries(werte)) document.getElementById(id).textContent = betrag;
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

async function bezahle(kauf, { name, email }) {
  const { actions, zeige } = kauf;
  const gezeigt = gezeigteBetraege();
  const karte = await actions.validateElements();
  if (karte.type === "error") return melde("zahlungsHinweis", karte.error.message);
  const ablehnung = await haltZustimmungFest(actions, { kasse: kauf.kasse, email, fassung: kauf.fassung() });
  if (ablehnung) return nachAblehnung(ablehnung, { kauf, tarif: kauf.tarif, ansicht: kauf.ansicht, neueKasse: () => buchen(kauf.ansicht) });
  if (name !== null) {
    const benannt = await actions.updateIndividualName(name);
    if (benannt.type === "error") return melde("kaufMeldung", benannt.error.message);
  }
  if (!zeige(actions.getSession())) return false;
  if (gezeigteBetraege() !== gezeigt) return melde("kaufMeldung", t("buchen.betragGeaendert"));
  const ergebnis = await actions.confirm({ email });
  if (ergebnis.type === "error") return melde("zahlungsHinweis", ergebnis.error.message);
  return true;
}

let verwerfeKasse = () => {};

async function zeigeBestellung(plan, sitzung, ansicht) {
  const { kasse, clientSecret, publishableKey, email, zustimmung } = sitzung;
  const Stripe = await ladeStripe();
  const checkout = Stripe(publishableKey).initCheckoutElementsSdk({ clientSecret });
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
    return true;
  };
  checkout.on("change", zeige);
  if (!zeige(geladen.actions.getSession())) return;

  let { fassung } = zustimmung;
  const kauf = {
    actions: geladen.actions,
    zeige,
    ansicht,
    kasse,
    tarif: plan.slug,
    fassung: () => fassung,
    merkeFassung: (neue) => {
      fassung = neue;
    },
  };
  bereiteFormularVor({ kontoEmail: email, zustimmungText: zustimmung.text, bezahle: (angaben) => bezahle(kauf, angaben) });
  document.getElementById("tarifName").textContent = plan.name;
  ansicht.zeige("bestellung");
  zahlungsfeld = checkout.createPaymentElement({ wallets: { link: "never" } });
  zahlungsfeld.on("loaderror", ({ error }) => {
    console.error("[bezahlen]", error);
    gibAuf("zahlungLaedtNicht");
  });
  zahlungsfeld.mount("#zahlungsfeld");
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
