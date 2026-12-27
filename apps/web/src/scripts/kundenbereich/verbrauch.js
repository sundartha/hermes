import { AUTH_STATE, hasRunningSubscription, quotaFrom } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { fill, periodEndDay, quotaLeftPercent } from "../../lib/subscribe.js";
import { section } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const area = byId("kb-verbrauch");
const share = byId("kb-anteil");
const until = byId("kb-verbrauch-bis");
const again = byId("kb-verbrauch-neu");
const gauge = byId("kb-mass");

function select({ state, data }) {
  if (state !== AUTH_STATE.AUTHENTICATED || !hasRunningSubscription(data)) return null;
  const quota = quotaFrom(data);
  if (!quota?.includedMinutes) return null;
  const { zustand, currentPeriodEnd, cancelAtPeriodEnd } = data.subscription;
  const percent = quotaLeftPercent(quota);
  const periodEnd = zustand === "zahlung_offen" ? null : currentPeriodEnd;
  return { percent, periodEnd, startsAgain: percent === 0 && !cancelAtPeriodEnd };
}

function draw(view) {
  area.hidden = !view;
  if (!view) {
    for (const element of [share, until, again]) element.textContent = "";
    gauge.removeAttribute("aria-label");
    gauge.style.removeProperty("--anteil");
    return;
  }
  const { percent, periodEnd, startsAgain } = view;
  const day = periodEndDay(periodEnd);
  share.textContent = fill(t("konto.prozent"), { prozent: percent });
  until.textContent = day ? fill(t("konto.bisTag"), { tag: day }) : "";
  again.textContent = day && startsAgain ? fill(t("konto.vonVorn"), { tag: day }) : "";
  gauge.setAttribute("aria-label", fill(t("konto.massAria"), { prozent: percent }));
  gauge.style.setProperty("--anteil", `${percent}%`);
}

section({ select, draw });
