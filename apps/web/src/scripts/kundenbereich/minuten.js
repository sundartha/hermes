import { AUTH_STATE, minutePacksFrom, quotaFrom } from "../../lib/api.js";
import { fuelleText, getLang, t } from "../../lib/i18n.js";
import { nextPlan, packOffers } from "../../lib/minute-packs.js";
import { findPlan, formatPlanPrice, formatTalkTimeRatio } from "../../lib/plans.js";
import { fill, periodEndDay, quotaLeftPercent } from "../../lib/subscribe.js";
import { SUBSCRIPTION_HASH } from "../../lib/window-intent.js";
import { wireSheet } from "./blatt.js";
import { OUTCOME, placeOrder } from "./minuten-kauf.js";
import { reload, section } from "./sitzung.js";

const LOW_PERCENT = 25;
const FIRST_CHECK_MS = 3000;
const LAST_CHECK_MS = 96_000;
const CHECK_SLOWDOWN = 2;

const NOTICES = Object.freeze({
  [OUTCOME.PROCESSING]: "minuten.wartet",
  [OUTCOME.DECLINED]: "minuten.abgelehnt",
  [OUTCOME.NOT_APPROVED]: "minuten.nichtFreigegeben",
  [OUTCOME.NO_PAYMENT_METHOD]: "minuten.ohneZahlungsmittel",
  [OUTCOME.CONSENT_OUTDATED]: "minuten.zustimmungNeu",
  [OUTCOME.UNAVAILABLE]: "minuten.geradeNicht",
  [OUTCOME.UNKNOWN]: "minuten.ungewiss",
});
const PAYMENT_MAY_HAVE_ARRIVED = [OUTCOME.PROCESSING, OUTCOME.UNKNOWN];

const byId = (id) => document.getElementById(id);
const opener = byId("kb-minuten-oeffnen");
const sheet = byId("kb-minuten");
const sheetBody = byId("kb-minuten-rumpf");
const heading = byId("kb-minuten-titel");
const order = byId("kb-minuten-bestellung");
const buy = byId("kb-minuten-kaufen");
const consentText = byId("kb-minuten-zustimmung");
const planHint = byId("kb-minuten-tarif");
const notice = byId("kb-minuten-meldung");
const receipt = byId("kb-minuten-fertig");
const drawer = wireSheet("kb-minuten");

const price = ({ amountCents, currency }) => formatPlanPrice(amountCents, currency, getLang());
const place = (slug) => order.querySelector(`[data-paket="${slug}"]`);
let offers = [];
let consent = null;
let validUntil = null;
let placed = null;
let isPaying = false;
let result = null;

function select({ state, data }) {
  if (state !== AUTH_STATE.AUTHENTICATED) return null;
  const minutePacks = minutePacksFrom(data);
  const { zustand, planSlug, talkTimeRatio, cancelAtPeriodEnd, currentPeriodEnd } = data.subscription ?? {};
  if (!minutePacks || zustand !== "aktiv" || cancelAtPeriodEnd || !currentPeriodEnd) return null;
  const quota = quotaFrom(data);
  return { ...minutePacks, planSlug, talkTimeRatio, currentPeriodEnd, isLow: Boolean(quota) && quotaLeftPercent(quota) <= LOW_PERCENT };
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

function drawPlanHint({ planSlug, talkTimeRatio }) {
  const larger = nextPlan(planSlug);
  planHint.hidden = !larger;
  if (!larger) return;
  const own = findPlan(planSlug);
  fuelleText(planHint.querySelector("p"), talkTimeRatio ? "minuten.tarif" : "minuten.tarifOhneVergleich", {
    tarif: larger.name,
    verhaeltnis: formatTalkTimeRatio(larger, getLang(), own),
    bisher: own.name,
    preis: price(larger),
  });
}

function drawConsent(latest) {
  consent = latest;
  if (consentText.textContent === latest.text) return;
  order.elements.zustimmung.checked = false;
  consentText.textContent = latest.text;
}

function drawValidity(periodEnd) {
  const tag = periodEndDay(periodEnd);
  fuelleText(byId("kb-minuten-gueltig"), "minuten.punktGueltig", { tag });
  fuelleText(byId("kb-minuten-klein"), "minuten.klein", { tag });
}

function drawBuyButton() {
  const chosen = offers.find(({ slug }) => slug === order.elements.paket.value);
  if (isPaying) buy.textContent = t("minuten.laeuft");
  else buy.textContent = chosen ? fill(t("minuten.kaufen"), { minuten: chosen.minutes, preis: price(chosen) }) : "";
}

function drawReceipt() {
  const isDone = result?.outcome === OUTCOME.DONE;
  order.hidden = isDone;
  receipt.hidden = !isDone;
  if (!isDone) return;
  byId("kb-minuten-fertig-menge").textContent = fill(t("minuten.fertigMenge"), { minuten: result.minutes });
  byId("kb-minuten-fertig-text").textContent = fill(t("minuten.fertigText"), { tag: periodEndDay(validUntil) });
}

function drawPurchase() {
  const isProcessing = result?.outcome === OUTCOME.PROCESSING;
  const key = NOTICES[result?.outcome];
  buy.hidden = isProcessing;
  buy.disabled = isPaying;
  buy.classList.toggle("ist-am-zahlen", isPaying);
  for (const choice of order.elements.paket) choice.disabled = isPaying || Boolean(placed);
  order.elements.zustimmung.disabled = isPaying || Boolean(placed);
  notice.hidden = isPaying || !key;
  notice.textContent = key ? t(key) : "";
  notice.classList.toggle("ist-fehler", !isProcessing);
  drawBuyButton();
  drawReceipt();
}

function focusResult() {
  if (!sheet.open) return;
  if (receipt.hidden) notice.focus();
  else receipt.querySelector("[tabindex]").focus();
}

function settle(latest) {
  isPaying = false;
  result = latest;
  if (!PAYMENT_MAY_HAVE_ARRIVED.includes(latest.outcome)) placed = null;
  if (latest.outcome === OUTCOME.CONSENT_OUTDATED) {
    drawConsent(latest.consent ?? consent);
    order.elements.zustimmung.checked = false;
  }
  drawPurchase();
  focusResult();
}

function checkLater(delay = FIRST_CHECK_MS) {
  if (delay > LAST_CHECK_MS) return;
  setTimeout(async () => {
    const latest = await placeOrder(placed);
    if (PAYMENT_MAY_HAVE_ARRIVED.includes(latest.outcome)) return checkLater(delay * CHECK_SLOWDOWN);
    settle(latest);
    reload();
  }, delay);
}

async function purchase() {
  if (isPaying) return;
  placed ??= { paket: order.elements.paket.value, auftrag: crypto.randomUUID(), fassung: consent.fassung };
  isPaying = true;
  drawPurchase();
  const latest = await placeOrder(placed);
  settle(latest);
  if (latest.outcome === OUTCOME.PROCESSING) checkLater();
  else reload();
}

function startOver() {
  if (isPaying || !result || PAYMENT_MAY_HAVE_ARRIVED.includes(result.outcome)) return;
  if (result.outcome === OUTCOME.DONE) order.elements.zustimmung.checked = false;
  result = null;
  drawPurchase();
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
  validUntil = view.currentPeriodEnd;
  if (!placed) drawConsent(view.zustimmung);
  drawValidity(validUntil);
  drawPlanHint(view);
  drawPurchase();
}

order.addEventListener("change", drawBuyButton);
order.addEventListener("submit", (event) => {
  event.preventDefault();
  purchase();
});
byId("kb-minuten-fertig-zu").addEventListener("click", () => drawer.shut());
opener.addEventListener("click", () => {
  drawer.open();
  sheetBody.scrollTop = 0;
});
byId("kb-minuten-tarif-ansehen").addEventListener("click", () => {
  drawer.shut();
  location.replace(SUBSCRIPTION_HASH);
});
sheet.addEventListener("close", () => {
  startOver();
  opener.focus({ preventScroll: true });
});
section({ select, draw });
