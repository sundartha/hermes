import { AUTH_STATE, hasRunningSubscription, quotaFrom } from "../../lib/api.js";
import { getLang, t } from "../../lib/i18n.js";
import { findPlan, formatPlanPrice } from "../../lib/plans.js";
import { fill, periodEndDay, quotaUsedPercent } from "../../lib/subscribe.js";
import { section } from "./sitzung.js";

const PERCENT_MAX = 100;

const byId = (id) => document.getElementById(id);
const area = byId("kb-verbrauch");
const tariff = byId("kb-tarif");
const time = byId("kb-zeit");
const share = byId("kb-anteil");
const gauge = byId("kb-mass");
const sentence = byId("kb-verbrauch-satz");
const choosePlan = byId("kb-tarifwahl");

function select({ state, data }) {
  if (state !== AUTH_STATE.AUTHENTICATED) return null;
  if (!hasRunningSubscription(data)) return { running: false };
  const { zustand, planSlug, currentPeriodEnd, cancelAtPeriodEnd } = data.subscription;
  return { running: true, zustand, planSlug, currentPeriodEnd, cancelAtPeriodEnd, quota: quotaFrom(data) };
}

function tariffLine(slug) {
  const plan = findPlan(slug);
  if (!plan) return "";
  const price = formatPlanPrice(plan.amountCents, plan.currency, getLang());
  return fill(t("konto.tarifZeile"), { name: plan.name, preis: price });
}

function usedUpKey(cancelled, day) {
  if (!day) return "konto.aufgebraucht";
  return cancelled ? "konto.aufgebrauchtEnde" : "konto.aufgebrauchtBis";
}

function usageSentence(view, percent) {
  if (view.zustand === "zahlung_offen") return t("konto.zahlungOffen");
  if (!view.quota) return "";
  const day = periodEndDay(view.currentPeriodEnd);
  if (view.quota.remainingMinutes <= 0) return fill(t(usedUpKey(view.cancelAtPeriodEnd, day)), { tag: day });
  if (!day) return "";
  const key = view.cancelAtPeriodEnd ? "konto.nochBisEnde" : "konto.nochBis";
  return fill(t(key), { rest: PERCENT_MAX - percent, tag: day });
}

function drawTime(quota, percent) {
  time.hidden = !quota?.includedMinutes;
  share.textContent = time.hidden ? "" : fill(t("konto.prozent"), { prozent: percent });
  gauge.setAttribute("aria-label", time.hidden ? "" : fill(t("konto.massAria"), { prozent: percent }));
  gauge.style.setProperty("--anteil", `${percent}%`);
}

function draw(view) {
  area.hidden = !view;
  if (!view) return;
  const percent = quotaUsedPercent(view.quota);
  tariff.textContent = view.running ? tariffLine(view.planSlug) : "";
  drawTime(view.quota, percent);
  sentence.textContent = view.running ? usageSentence(view, percent) : "";
  choosePlan.hidden = view.running;
}

section({ select, draw });
