import { fetchPlans, fetchUpgradePreview } from "../../../lib/api.js";
import { fuelleText, getLang, t } from "../../../lib/i18n.js";
import { formatPlanPrice } from "../../../lib/plans.js";
import { fill, periodEndDay } from "../../../lib/subscribe.js";

const element = (id) => document.getElementById(id);
const geld = ({ amountCents, currency }) => formatPlanPrice(amountCents, currency, getLang());

let angebot = null;
let gesperrt = false;
let lauf = 0;

async function monatspreis(slug) {
  const tarif = (await fetchPlans()).find((eintrag) => eintrag.slug === slug);
  if (!tarif) throw new Error(`${slug} fehlt in /api/plans`);
  return geld(tarif);
}

async function ladeProAngebot({ subscription: { cancelAt }, publishableKey }) {
  const [vorschau, preis] = await Promise.all([fetchUpgradePreview(), monatspreis("business")]);
  const { prorationDate } = vorschau;
  return { prorationDate, publishableKey, hebtKuendigungAuf: Boolean(cancelAt), betrag: geld(vorschau), preis };
}

function zeichneProAngebot(geladen) {
  angebot = geladen;
  const { betrag, preis, hebtKuendigungAuf } = angebot;
  element("aboProPreis").textContent = preis;
  fuelleText(element("aboProText"), "buchen.proText", { betrag, preis });
  element("aboProKuendigung").hidden = !hebtKuendigungAuf;
  element("zuPro").textContent = fill(t("buchen.zuPro"), { betrag });
  element("zuPro").disabled = false;
  element("aboPro").hidden = false;
}

async function ladeStarterAngebot({ subscription: { cancelAt, currentPeriodEnd } }) {
  return { preis: await monatspreis("starter"), tag: periodEndDay(currentPeriodEnd), hebtKuendigungAuf: Boolean(cancelAt) };
}

function zeichneStarterAngebot({ preis, tag, hebtKuendigungAuf }) {
  element("aboStarterText").textContent = fill(t("buchen.starterText"), { preis, tag });
  element("aboStarterKuendigung").hidden = !hebtKuendigungAuf;
  element("aboStarter").hidden = false;
}

function moeglichesAngebot({ subscription, publishableKey }) {
  const { zustand, planSlug, scheduledChange, currentPeriodEnd } = subscription;
  if (zustand !== "aktiv") return null;
  if (planSlug === "starter" && publishableKey && !gesperrt) return { lade: ladeProAngebot, zeichne: zeichneProAngebot };
  if (planSlug === "business" && currentPeriodEnd && !scheduledChange) return { lade: ladeStarterAngebot, zeichne: zeichneStarterAngebot };
  return null;
}

export function verwirfAngebot() {
  lauf += 1;
  angebot = null;
  element("aboPro").hidden = true;
  element("aboStarter").hidden = true;
}

export async function zeigeAngebot(stand) {
  verwirfAngebot();
  const meinLauf = lauf;
  const moeglich = moeglichesAngebot(stand);
  if (!moeglich) return;
  try {
    const geladen = await moeglich.lade(stand);
    if (meinLauf === lauf) moeglich.zeichne(geladen);
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
  }
}

export function nimmAngebotAn() {
  gesperrt = true;
  element("zuPro").disabled = true;
  return angebot;
}

export function erlaubeNeuesAngebot() {
  gesperrt = false;
}
