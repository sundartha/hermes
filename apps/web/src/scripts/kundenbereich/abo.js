import { AUTH_STATE, hasRunningSubscription, quotaFrom } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { fill, periodEndDay, showsSwitchToPro } from "../../lib/subscribe.js";
import { section } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const area = byId("abrechnung");
const status = byId("kb-abo-stand");
const resolvePayment = byId("kb-zahlung");
const switchToPro = byId("kb-aufpro");
const manage = byId("kb-verwalten");

function select({ state, data }) {
  if (state !== AUTH_STATE.AUTHENTICATED || !hasRunningSubscription(data)) return null;
  const { zustand, currentPeriodEnd, cancelAtPeriodEnd } = data.subscription;
  const usedUp = quotaFrom(data)?.remainingMinutes <= 0;
  return {
    due: zustand === "zahlung_offen",
    cancelled: Boolean(cancelAtPeriodEnd),
    stillCalls: zustand === "aktiv" && !usedUp,
    currentPeriodEnd,
    upgrade: showsSwitchToPro(data.subscription),
  };
}

function cancelledSentence({ stillCalls, currentPeriodEnd }) {
  const day = periodEndDay(currentPeriodEnd);
  if (!day) return t("konto.gekuendigt");
  return fill(t(stillCalls ? "konto.telefoniertBis" : "konto.endetAm"), { tag: day });
}

function draw(view) {
  area.hidden = !view;
  if (!view) return;
  status.textContent = view.cancelled ? cancelledSentence(view) : "";
  status.hidden = !view.cancelled;
  resolvePayment.hidden = !view.due;
  switchToPro.hidden = !view.upgrade;
  manage.hidden = view.due;
}

section({ select, draw });
