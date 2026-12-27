import { AUTH_STATE, hasRunningSubscription } from "../../lib/api.js";
import { getLang, t } from "../../lib/i18n.js";
import { findPlan, formatPlanPrice } from "../../lib/plans.js";
import { fill, periodEndDay } from "../../lib/subscribe.js";
import { section } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const value = byId("kb-abo-wert");
const way = byId("kb-abo-weg");
const ending = byId("kb-abo-ende");

function select({ state, data }) {
  if (state !== AUTH_STATE.AUTHENTICATED || !hasRunningSubscription(data)) return null;
  const { zustand, planSlug, currentPeriodEnd, cancelAtPeriodEnd } = data.subscription;
  return { due: zustand === "zahlung_offen", planSlug, currentPeriodEnd, cancelled: Boolean(cancelAtPeriodEnd) };
}

function planLine(slug) {
  const plan = findPlan(slug);
  if (!plan) return "";
  return fill(t("konto.tarifZeile"), { name: plan.name, preis: formatPlanPrice(plan.amountCents, plan.currency, getLang()) });
}

function subscriptionTexts(subscription) {
  if (!subscription) return { value: "", way: "konto.waehlTarif", ending: "" };
  const { due, planSlug, currentPeriodEnd, cancelled } = subscription;
  const day = periodEndDay(currentPeriodEnd);
  const end = day ? fill(t("konto.endetAm"), { tag: day }) : t("konto.gekuendigt");
  const release = t(day ? "konto.nummerFrei" : "konto.nummerFreiOhneTag");
  if (due) return { value: t("konto.zahlungOffen"), way: "konto.klaeren", ending: cancelled ? `${end}. ${release}` : "" };
  return { value: cancelled ? end : planLine(planSlug), way: "konto.verwalten", ending: cancelled ? release : "" };
}

function draw(view) {
  const texts = subscriptionTexts(view);
  value.textContent = texts.value;
  way.textContent = t(texts.way);
  ending.textContent = texts.ending;
}

section({ select, draw });
