import { AUTH_STATE, minutePacksFrom, quotaFrom } from "../../lib/api.js";
import { fuelleText, getLang, t } from "../../lib/i18n.js";
import { nextPlan, packOffers } from "../../lib/minute-packs.js";
import { formatPlanPrice } from "../../lib/plans.js";
import { fill, periodEndDay, quotaLeftPercent } from "../../lib/subscribe.js";
import { SUBSCRIPTION_HASH } from "../../lib/window-intent.js";
import { wireSheet } from "./blatt.js";
import { section } from "./sitzung.js";

const LOW_PERCENT = 25;

const byId = (id) => document.getElementById(id);
const opener = byId("kb-minuten-oeffnen");
const sheet = byId("kb-minuten");
const sheetBody = byId("kb-minuten-rumpf");
const heading = byId("kb-minuten-titel");
const order = byId("kb-minuten-bestellung");
const buy = byId("kb-minuten-kaufen");
const consentText = byId("kb-minuten-zustimmung");
const planHint = byId("kb-minuten-tarif");
const drawer = wireSheet("kb-minuten");

const price = ({ amountCents, currency }) => formatPlanPrice(amountCents, currency, getLang());
const place = (slug) => order.querySelector(`[data-paket="${slug}"]`);
let offers = [];

function select({ state, data }) {
  if (state !== AUTH_STATE.AUTHENTICATED) return null;
  const minutePacks = minutePacksFrom(data);
  const { zustand, planSlug, cancelAtPeriodEnd, currentPeriodEnd } = data.subscription ?? {};
  if (!minutePacks || zustand !== "aktiv" || cancelAtPeriodEnd || !currentPeriodEnd) return null;
  const quota = quotaFrom(data);
  return { ...minutePacks, planSlug, currentPeriodEnd, isLow: Boolean(quota) && quotaLeftPercent(quota) <= LOW_PERCENT };
}

function drawOffer({ slug, minutes, featured, centsPerMinute, savedPercent, shareOfLargest, ...pack }) {
  const label = place(slug);
  const texts = {
    minuten: String(minutes),
    preis: price(pack),
    jeMinute: fill(t("minuten.jeMinute"), { cent: centsPerMinute }),
    guenstiger: savedPercent ? fill(t("minuten.guenstiger"), { prozent: savedPercent }) : "",
  };
  for (const [name, text] of Object.entries(texts)) label.querySelector(`[data-angabe="${name}"]`).textContent = text;
  label.classList.toggle("ist-empfohlen", Boolean(featured));
  label.style.setProperty("--anteil", shareOfLargest);
}

function drawPlanHint(plan) {
  planHint.hidden = !plan;
  if (!plan) return;
  fuelleText(planHint.querySelector("p"), "minuten.tarif", { tarif: plan.name, minuten: plan.includedMinutes, preis: price(plan) });
}

function drawConsent(text) {
  if (consentText.textContent === text) return;
  order.elements.zustimmung.checked = false;
  consentText.textContent = text;
}

function drawValidity(periodEnd) {
  const tag = periodEndDay(periodEnd);
  fuelleText(byId("kb-minuten-gueltig"), "minuten.punktGueltig", { tag });
  fuelleText(byId("kb-minuten-klein"), "minuten.klein", { tag });
}

function drawBuyButton() {
  const chosen = offers.find(({ slug }) => slug === order.elements.paket.value);
  buy.textContent = chosen ? fill(t("minuten.kaufen"), { minuten: chosen.minutes, preis: price(chosen) }) : "";
}

function draw(view) {
  opener.hidden = !view;
  opener.classList.toggle("ist-knapp", Boolean(view?.isLow));
  offers = view ? packOffers(view.packs) : [];
  if (!view) {
    if (sheet.open) drawer.shut();
    return;
  }
  fuelleText(heading, "minuten.titel", {});
  offers.forEach(drawOffer);
  if (!order.elements.paket.value) order.elements.paket.value = offers.find(({ featured }) => featured)?.slug ?? offers[0].slug;
  drawConsent(view.zustimmung.text);
  drawValidity(view.currentPeriodEnd);
  drawPlanHint(nextPlan(view.planSlug));
  drawBuyButton();
}

order.addEventListener("change", drawBuyButton);
order.addEventListener("submit", (event) => event.preventDefault());
opener.addEventListener("click", () => {
  drawer.open();
  sheetBody.scrollTop = 0;
});
byId("kb-minuten-tarif-ansehen").addEventListener("click", () => {
  drawer.shut();
  location.replace(SUBSCRIPTION_HASH);
});
sheet.addEventListener("close", () => opener.focus({ preventScroll: true }));
section({ select, draw });
