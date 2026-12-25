import { fetchPlans, fetchUpgradePreview } from "../../lib/api.js";
import { getLang, t } from "../../lib/i18n.js";
import { formatPlanPrice } from "../../lib/plans.js";
import { fill } from "../../lib/subscribe.js";

const element = (id) => document.getElementById(id);
const geld = ({ amountCents, currency }) => formatPlanPrice(amountCents, currency, getLang());

let angebot = null;
let gesperrt = false;
let lauf = 0;

async function ladeAngebot(publishableKey) {
  try {
    const [vorschau, tarife] = await Promise.all([fetchUpgradePreview(), fetchPlans()]);
    const pro = tarife.find(({ slug }) => slug === "business");
    if (!pro) throw new Error("Pro fehlt in /api/plans");
    return { prorationDate: vorschau.prorationDate, publishableKey, betrag: geld(vorschau), preis: geld(pro) };
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return null;
  }
}

export async function zeigeProAngebot({ subscription: { zustand, planSlug, cancelAt }, publishableKey }) {
  lauf += 1;
  const meinLauf = lauf;
  element("aboPro").hidden = true;
  if (gesperrt || !publishableKey || zustand !== "aktiv" || planSlug !== "starter") return;
  const geladen = await ladeAngebot(publishableKey);
  if (!geladen || meinLauf !== lauf) return;
  angebot = geladen;
  const { betrag, preis } = angebot;
  element("aboProText").textContent = fill(t("buchen.proText"), { betrag, preis });
  element("aboProKuendigung").hidden = !cancelAt;
  element("zuPro").textContent = fill(t("buchen.zuPro"), { betrag });
  element("zuPro").disabled = false;
  element("aboPro").hidden = false;
}

export function nimmAngebotAn() {
  gesperrt = true;
  element("zuPro").disabled = true;
  return angebot;
}

export function erlaubeNeuesAngebot() {
  gesperrt = false;
}
