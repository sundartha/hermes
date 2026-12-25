import { startCheckoutSession } from "../../lib/api.js";
import { PLAN_CATALOG } from "../../lib/plans.js";
import { ladeStripe } from "../../lib/stripe-laden.js";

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

async function oeffneKasse(plan, zeigeAnsicht) {
  const { clientSecret, publishableKey } = await startCheckoutSession(plan.slug);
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
