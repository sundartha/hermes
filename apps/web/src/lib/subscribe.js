import {
  ApiError,
  HTTP_CONFLICT,
  HTTP_UNAUTHORIZED,
  startBillingSetupCheckout,
  RUNNING_ZUSTAENDE,
} from "./api.js";
import { PLAN_CATALOG, formatPlanPrice } from "./plans.js";
import { el } from "./render.js";
import { getLang, t, STRINGS } from "./i18n.js";

export function fill(text, values) {
  return Object.entries(values).reduce((out, [name, value]) => out.replace(`{${name}}`, () => String(value)), text);
}

function englishDict(prefix, keys) {
  return Object.freeze(Object.fromEntries(keys.map((key) => [key, STRINGS.en[`${prefix}${key}`]])));
}

const PLAN_ATTR = "plan";
const FEE_NOTICE_PREFIX = "+ ";


export const SUBSCRIBE_MESSAGES = englishDict("subMsg_", [
  "booked",
  "alreadySubscribed",
  "sessionExpired",
  "failed",
  "checkoutFailed",
]);
function subscribeMessage(key) {
  return t(`subMsg_${key}`);
}

function priceLine(doc, plan) {
  const line = el(doc, "div", "plan-price", formatPlanPrice(plan.amountCents, plan.currency, getLang()));
  line.append(el(doc, "span", "plan-per", t("subPriceCadence")));
  return line;
}

function featureList(doc, features) {
  const list = el(doc, "ul", "plan-features");
  for (const feature of features) list.append(el(doc, "li", "plan-feature", feature));
  return list;
}

function feeLine(doc, fee) {
  if (!fee) return null;
  const price = formatPlanPrice(fee.amountCents, fee.currency, getLang());
  const suffix = t("subFeeSuffix");
  return el(doc, "div", "plan-fee", `${FEE_NOTICE_PREFIX}${price}${suffix}`);
}

function subscribeButton(doc, slug) {
  const btn = el(doc, "button", "btn plan-cta", t("subSubscribe"));
  btn.type = "button";
  btn.dataset[PLAN_ATTR] = slug;
  return btn;
}

function planTile(doc, plan, fee) {
  const tile = el(doc, "div", plan.featured ? "plan plan--featured" : "plan");
  if (plan.featured) tile.append(el(doc, "span", "plan-badge", t("subPopular")));
  tile.append(el(doc, "div", "plan-name", plan.name), priceLine(doc, plan), featureList(doc, t(`planFeatures_${plan.slug}`)));
  const feeEl = feeLine(doc, fee);
  if (feeEl) tile.append(feeEl);
  tile.append(subscribeButton(doc, plan.slug));
  return tile;
}

export function planTiles(doc, fee = null) {
  return PLAN_CATALOG.map((plan) => planTile(doc, plan, fee));
}

export function quotaLine(quota) {
  if (!quota) return null;
  return fill(t("subQuota"), { remaining: quota.remainingMinutes, included: quota.includedMinutes });
}

const PERCENT_MIN = 0;
const PERCENT_MAX = 100;

export function quotaUsedPercent(quota) {
  if (!quota || !quota.includedMinutes) return PERCENT_MIN;
  const used = quota.includedMinutes - quota.remainingMinutes;
  const percent = Math.round((used / quota.includedMinutes) * 100);
  return Math.min(PERCENT_MAX, Math.max(PERCENT_MIN, percent));
}

const MS_PER_SECOND = 1000;

const dateLocale = () => (getLang() === "de" ? "de-DE" : "en-US");

export function periodEndDay(epochSeconds) {
  if (!epochSeconds) return "";
  return new Date(epochSeconds * MS_PER_SECOND).toLocaleDateString(dateLocale(), { day: "numeric", month: "long" });
}

export function invoiceDay(epochSeconds) {
  return new Date(epochSeconds * MS_PER_SECOND).toLocaleDateString(dateLocale(), { day: "numeric", month: "long", year: "numeric" });
}

export function landName(code) {
  return new Intl.DisplayNames([dateLocale()], { type: "region", style: "short" }).of(code);
}

export function landNamen(codes) {
  return new Intl.ListFormat(dateLocale()).format(codes.map(landName));
}

const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;
const SHORT_DAY = Object.freeze({ weekday: "short", day: "numeric", month: "short" });
const LONG_DAY = Object.freeze({ day: "numeric", month: "long" });

const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

function nearDayName(date) {
  const daysAgo = Math.round((midnight(new Date()) - midnight(date)) / MS_PER_DAY);
  if (daysAgo === 0) return t("konto.heute");
  return daysAgo === 1 ? t("konto.gestern") : "";
}

function clockTime(date) {
  const hour = getLang() === "de" ? "2-digit" : "numeric";
  return date.toLocaleTimeString(dateLocale(), { hour, minute: "2-digit" });
}

const validDate = (timestamp) => (Number.isNaN(Date.parse(timestamp)) ? null : new Date(timestamp));

export function callShortTime(timestamp) {
  const date = validDate(timestamp);
  if (!date) return "";
  return `${nearDayName(date) || date.toLocaleDateString(dateLocale(), SHORT_DAY)}, ${clockTime(date)}`;
}

export function callLongTime(timestamp) {
  const date = validDate(timestamp);
  if (!date) return "";
  const near = nearDayName(date);
  const day = date.toLocaleDateString(dateLocale(), LONG_DAY);
  return fill(t("konto.wannUhr"), { tag: near ? `${near}, ${day}` : day, uhr: clockTime(date) });
}

export function talkMinutes({ answeredAt, endedAt }) {
  const milliseconds = Date.parse(endedAt) - Date.parse(answeredAt);
  return milliseconds > 0 ? Math.max(1, Math.round(milliseconds / MS_PER_MINUTE)) : 0;
}

function isConflict(err) {
  return err instanceof ApiError && err.status === HTTP_CONFLICT;
}
function isUnauthorized(err) {
  return err instanceof ApiError && err.status === HTTP_UNAUTHORIZED;
}

function checkoutErrorMessage(err) {
  if (isConflict(err)) return subscribeMessage("alreadySubscribed");
  if (isUnauthorized(err)) return subscribeMessage("sessionExpired");
  return subscribeMessage("checkoutFailed");
}

async function runSubscribe(plan, opts) {
  try {
    const url = await startBillingSetupCheckout(plan);
    opts.navigate(url);
  } catch (err) {
    opts.onMessage(checkoutErrorMessage(err), false);
  }
}

function browserNavigate(url) {
  window.location.assign(url);
}

export function wireSubscribe(container, { onMessage, navigate = browserNavigate } = {}) {
  let busy = false;
  container.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-plan]");
    if (!btn || busy) return undefined;
    busy = true;
    return runSubscribe(btn.dataset[PLAN_ATTR], { onMessage, navigate }).finally(() => {
      busy = false;
    });
  });
}

export const PLAN_CHOICE_COPY = englishDict("subChoice_", ["title", "subtitle", "bannerTitle", "bannerText"]);
function planChoiceText(key) {
  return t(`subChoice_${key}`);
}

export function renderPlanChoice(doc, els, fee = null) {
  els.title.textContent = planChoiceText("title");
  els.subtitle.textContent = planChoiceText("subtitle");
  els.tiles.replaceChildren(...planTiles(doc, fee));
  els.skip.hidden = false;
  Object.assign(els.restore, { hidden: true });
}

export function dismissPlanChoice(els) {
  els.title.textContent = planChoiceText("bannerTitle");
  els.subtitle.textContent = planChoiceText("bannerText");
  els.tiles.replaceChildren();
  els.skip.hidden = true;
  Object.assign(els.restore, { hidden: false });
}

export function showsPortalLink(zustand) {
  return RUNNING_ZUSTAENDE.includes(zustand);
}
export function manageSubscriptionLabel() {
  return getLang() === "de" ? "Abo verwalten" : "Manage subscription";
}

export function showsSwitchToPro(subscription) {
  return (
    subscription?.zustand === "aktiv" &&
    subscription.planSlug === "starter" &&
    subscription.cancelAtPeriodEnd === false
  );
}
export function switchToProLabel() {
  return getLang() === "de" ? "Auf Pro wechseln" : "Switch to Pro";
}

export const CANCEL_BUTTON_LABEL = "Verträge hier kündigen";
export const CANCEL_BUTTON_LABEL_EN = "Cancel contracts here";
export const CANCEL_NOW_LABEL = "Jetzt kündigen";
export const CANCEL_NOW_LABEL_EN = "Cancel now";
export function cancelButtonLabel() {
  return getLang() === "de" ? CANCEL_BUTTON_LABEL : CANCEL_BUTTON_LABEL_EN;
}
