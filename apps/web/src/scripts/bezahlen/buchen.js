import { confirmCheckoutReady, startCheckoutSession } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { PLAN_CATALOG } from "../../lib/plans.js";
import { ladeStripe } from "../../lib/stripe-laden.js";
import { bereiteFormularVor, melde } from "./kaufformular.js";

const STANDARD_TARIF = "business";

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
  if (ergebnis.type !== "error") return true;
  console.error("[bezahlen]", serverFehler ?? ergebnis.error);
  return false;
}

async function bezahle({ actions, zeige, fassung }, { name, email }) {
  const gezeigt = gezeigteBetraege();
  const karte = await actions.validateElements();
  if (karte.type === "error") return melde("zahlungsHinweis", karte.error.message);
  if (name !== null) {
    const benannt = await actions.updateIndividualName(name);
    if (benannt.type === "error") return melde("kaufMeldung", benannt.error.message);
  }
  if (!(await haltZustimmungFest(actions, { email, fassung }))) return melde("kaufMeldung", t("buchen.nichtGeklappt"));
  if (!zeige(actions.getSession())) return false;
  if (gezeigteBetraege() !== gezeigt) return melde("kaufMeldung", t("buchen.betragGeaendert"));
  const ergebnis = await actions.confirm({ email });
  if (ergebnis.type === "error") return melde("zahlungsHinweis", ergebnis.error.message);
  return true;
}

async function oeffneKasse(plan, zeigeAnsicht) {
  const { clientSecret, publishableKey, email, zustimmung } = await startCheckoutSession(plan.slug);
  const Stripe = await ladeStripe();
  const kasse = Stripe(publishableKey).initCheckoutElementsSdk({ clientSecret });
  const geladen = await kasse.loadActions();
  if (geladen.type !== "success") throw new Error(geladen.error.message);

  let zahlungsfeld = null;
  let abgebrochen = false;
  const zeige = (sitzung) => {
    if (abgebrochen) return false;
    const werte = betraege(sitzung);
    if (!werte) {
      abgebrochen = true;
      zahlungsfeld?.destroy();
      trageEin({ betragMonat: "", betragSetup: "", betragHeute: "" });
      document.getElementById("tarifName").textContent = "";
      zeigeAnsicht("nichtMoeglich");
      return false;
    }
    trageEin(werte);
    return true;
  };
  kasse.on("change", zeige);
  if (!zeige(geladen.actions.getSession())) return;

  const kauf = { actions: geladen.actions, zeige, fassung: zustimmung.fassung };
  bereiteFormularVor({ kontoEmail: email, zustimmungText: zustimmung.text, bezahle: (angaben) => bezahle(kauf, angaben) });
  document.getElementById("tarifName").textContent = plan.name;
  zeigeAnsicht("bestellung");
  zahlungsfeld = kasse.createPaymentElement({ wallets: { link: "never" } });
  zahlungsfeld.mount("#zahlungsfeld");
}

export async function buchen(zeigeAnsicht) {
  try {
    await oeffneKasse(gewaehlterTarif(), zeigeAnsicht);
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    zeigeAnsicht("nichtMoeglich");
  }
}
