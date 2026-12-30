import { fetchPlans, fetchUpgradePreview } from "../../../lib/api.js";
import { fuelleText, getLang, t } from "../../../lib/i18n.js";
import { PLAN_CATALOG, findPlan, formatPlanPrice, planName } from "../../../lib/plans.js";
import { fill, paysTodaysPrice, periodEndDay, talkTimeSentence } from "../../../lib/subscribe.js";

const element = (id) => document.getElementById(id);
const alle = (auswahl) => document.querySelectorAll(auswahl);
const geld = ({ amountCents, currency }) => formatPlanPrice(amountCents, currency, getLang());
const rang = (slug) => PLAN_CATALOG.findIndex((tarif) => tarif.slug === slug);

const hochstufungen = new Map();
let gesperrt = false;
let lauf = 0;

const block = (art, slug) => document.querySelector(`[data-${art}="${slug}"]`);

const angabe = (ort, name) => ort.querySelector(`[data-angabe="${name}"]`);

function trageEin(ort, texte) {
  for (const [name, text] of Object.entries(texte)) angabe(ort, name).textContent = text;
}

async function ladeHochstufung(tarif, { subscription, publishableKey }) {
  const vorschau = await fetchUpgradePreview(tarif.slug);
  return {
    ziel: tarif.slug,
    laufend: subscription.planSlug,
    prorationDate: vorschau.prorationDate,
    creditCents: vorschau.creditCents,
    publishableKey,
    hebtKuendigungAuf: Boolean(subscription.cancelAt),
    betrag: geld(vorschau),
    abzug: geld({ amountCents: vorschau.creditCents, currency: vorschau.currency }),
  };
}

function zeichneHochstufung(tarif, angebot, vergleichStimmt) {
  const { betrag, abzug, creditCents, hebtKuendigungAuf } = angebot;
  const ziel = planName(tarif.slug);
  const preis = geld(tarif);
  const ort = block("hochstufung", tarif.slug);
  hochstufungen.set(tarif.slug, angebot);
  trageEin(ort, { preis, menge: talkTimeSentence(findPlan(tarif.slug)) });
  angabe(ort, "menge").hidden = !vergleichStimmt;
  fuelleText(angabe(ort, "text"), creditCents > 0 ? "buchen.hochText" : "buchen.hochTextOhneAbzug", { betrag, abzug, ziel, preis });
  ort.querySelector(".hebt-auf").hidden = !hebtKuendigungAuf;
  const knopf = ort.querySelector("button");
  knopf.textContent = fill(t("buchen.hochKnopf"), { betrag, ziel });
  knopf.disabled = false;
  ort.hidden = false;
}

function zeichneHerabstufung(tarif, { subscription: { planSlug, cancelAt, currentPeriodEnd } }) {
  const ort = block("herabstufung", tarif.slug);
  const ziel = planName(tarif.slug);
  trageEin(ort, { text: fill(t("buchen.herabText"), { ziel, preis: geld(tarif), tag: periodEndDay(currentPeriodEnd), tarif: planName(planSlug) }) });
  ort.querySelector(".hebt-auf").hidden = !cancelAt;
  ort.querySelector("button").textContent = fill(t("buchen.herabKnopf"), { ziel });
  ort.hidden = false;
  element("aboTarifZeile").hidden = false;
}

function moeglicheRichtungen({ subscription, publishableKey }) {
  const { zustand, scheduledChange, currentPeriodEnd } = subscription;
  if (zustand !== "aktiv" || scheduledChange) return { hoch: false, herab: false };
  return { hoch: Boolean(publishableKey) && !gesperrt, herab: Boolean(currentPeriodEnd) };
}

export function verwirfAngebot() {
  lauf += 1;
  hochstufungen.clear();
  for (const ort of alle("[data-hochstufung], [data-herabstufung], #aboTarifZeile")) ort.hidden = true;
}

async function zeigeHochstufung(tarif, stand, { meinLauf, vergleichStimmt }) {
  try {
    const angebot = await ladeHochstufung(tarif, stand);
    if (meinLauf === lauf) zeichneHochstufung(tarif, angebot, vergleichStimmt);
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
  }
}

export async function zeigeAngebot(stand) {
  verwirfAngebot();
  const meinLauf = lauf;
  const { hoch, herab } = moeglicheRichtungen(stand);
  if (!hoch && !herab) return;
  const { planSlug, priceCents } = stand.subscription;
  try {
    const tarife = await fetchPlans();
    if (meinLauf !== lauf) return;
    const hoehere = tarife.filter(({ slug }) => rang(slug) > rang(planSlug));
    const kleinereUndGuenstigere = tarife.filter(({ slug, amountCents }) => rang(slug) < rang(planSlug) && amountCents < priceCents);
    if (herab) for (const tarif of kleinereUndGuenstigere) zeichneHerabstufung(tarif, stand);
    const vergleichStimmt = paysTodaysPrice(stand.subscription, tarife);
    if (hoch) for (const tarif of hoehere) zeigeHochstufung(tarif, stand, { meinLauf, vergleichStimmt });
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
  }
}

export function nimmAngebotAn(slug) {
  gesperrt = true;
  for (const knopf of alle("[data-hochstufung] button")) knopf.disabled = true;
  return hochstufungen.get(slug);
}

export function erlaubeNeuesAngebot() {
  gesperrt = false;
}
