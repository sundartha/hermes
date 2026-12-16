import {
  ApiError,
  HTTP_CONFLICT,
  HTTP_UNAUTHORIZED,
  notifySessionExpired,
  startBillingSetupCheckout,
  startBillingCancel,
  startBillingResume,
  addNewsletterRecipient,
  removeNewsletterRecipient,
} from "./api.js";
import { PLAN_CATALOG, formatPlanPrice, findPlan } from "./plans.js";
import { el } from "./render.js";
import { getLang, t, STRINGS } from "./i18n.js";

function fill(text, values) {
  return Object.entries(values).reduce((out, [name, value]) => out.replace(`{${name}}`, () => String(value)), text);
}

function englishDict(prefix, keys) {
  return Object.freeze(Object.fromEntries(keys.map((key) => [key, STRINGS.en[`${prefix}${key}`]])));
}

function scopedMessage(prefix, key) {
  return t(key === "sessionExpired" ? "subMsg_sessionExpired" : `${prefix}${key}`);
}

const PLAN_ATTR = "plan";
const HTTP_BAD_REQUEST = 400;
const CONSENT_REQUIRED_CODE = "consent_required";
const FEE_NOTICE_PREFIX = "+ ";

const MS_PER_SECOND = 1000;
const DATE_LOCALE = "en-US";

export const SUBSCRIBE_MESSAGES = englishDict("subMsg_", [
  "booked",
  "alreadySubscribed",
  "sessionExpired",
  "failed",
  "checkoutFailed",
  "consentRequired",
]);
function subscribeMessage(key) {
  return scopedMessage("subMsg_", key);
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

function renewDate(epochSeconds) {
  if (!epochSeconds) return "";
  const d = new Date(epochSeconds * MS_PER_SECOND);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(getLang() === "de" ? DATE_LOCALE_DE : DATE_LOCALE);
}

function planName(slug) {
  const plan = findPlan(slug);
  if (plan) return plan.name;
  return slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : "";
}

export function subscriptionLine(sub) {
  const name = planName(sub.planSlug);
  const date = renewDate(sub.currentPeriodEnd);
  return fill(t(date ? "subActivePlanRenews" : "subActivePlan"), { name, date });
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

function isConflict(err) {
  return err instanceof ApiError && err.status === HTTP_CONFLICT;
}
function isUnauthorized(err) {
  return err instanceof ApiError && err.status === HTTP_UNAUTHORIZED;
}

function isConsentRequired(err) {
  return err instanceof ApiError && err.status === HTTP_BAD_REQUEST && err.code === CONSENT_REQUIRED_CODE;
}

function checkoutErrorMessage(err) {
  if (isConsentRequired(err)) return subscribeMessage("consentRequired");
  if (isConflict(err)) return subscribeMessage("alreadySubscribed");
  if (isUnauthorized(err)) return subscribeMessage("sessionExpired");
  return subscribeMessage("checkoutFailed");
}

async function runSubscribe(plan, opts) {
  try {
    const url = await startBillingSetupCheckout(plan, { widerrufBeginn: opts.widerrufBeginn });
    opts.navigate(url);
  } catch (err) {
    opts.onMessage(checkoutErrorMessage(err), false);
  }
}

function browserNavigate(url) {
  window.location.assign(url);
}

export function wireSubscribe(container, { onMessage, navigate = browserNavigate, consent } = {}) {
  let busy = false;
  const sync = () => {
    if (!consent) return;
    const { box, hint } = consent;
    for (const btn of container.querySelectorAll("[data-plan]")) btn.disabled = !box.checked;
    hint.hidden = box.checked;
  };
  consent?.box.addEventListener("change", sync);
  container.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-plan]");
    if (!btn || busy) return undefined;
    if (consent && !consent.box.checked) {
      onMessage(subscribeMessage("consentRequired"), false);
      return undefined;
    }
    busy = true;
    const widerrufBeginn = Boolean(consent);
    return runSubscribe(btn.dataset[PLAN_ATTR], { onMessage, navigate, widerrufBeginn }).finally(() => {
      busy = false;
    });
  });
  return sync;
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

const PORTAL_LINK_ZUSTAENDE = Object.freeze(["aktiv", "zahlung_offen"]);
export function showsPortalLink(zustand) {
  return PORTAL_LINK_ZUSTAENDE.includes(zustand);
}
export function manageSubscriptionLabel() {
  return getLang() === "de" ? "Abo verwalten" : "Manage subscription";
}

export const CANCEL_BUTTON_LABEL = "Verträge kündigen";
export const CONFIRM_CANCEL_BUTTON_LABEL = "Jetzt kündigen";
export const CANCEL_BUTTON_LABEL_EN = "Cancel contracts";
export const CONFIRM_CANCEL_BUTTON_LABEL_EN = "Cancel now";
export function cancelButtonLabel() {
  return getLang() === "de" ? CANCEL_BUTTON_LABEL : CANCEL_BUTTON_LABEL_EN;
}
export function confirmCancelButtonLabel() {
  return getLang() === "de" ? CONFIRM_CANCEL_BUTTON_LABEL : CONFIRM_CANCEL_BUTTON_LABEL_EN;
}
export const CANCEL_ABORT_LABEL = STRINGS.en.subCancelAbort;
export const RESUME_BUTTON_LABEL = STRINGS.en.subResume;
export function cancelAbortLabel() {
  return t("subCancelAbort");
}
export function resumeButtonLabel() {
  return t("subResume");
}

const DATE_LOCALE_DE = "de-DE";

export function cancelConfirmText(sub) {
  const name = planName(sub.planSlug);
  const date = renewDate(sub.currentPeriodEnd);
  return fill(t(date ? "subCancelConfirm" : "subCancelConfirmNoDate"), { name, date });
}

export function cancelStatusLine(sub) {
  const date = renewDate(sub.currentPeriodEnd);
  return fill(t(date ? "subCancelStatus" : "subCancelStatusNoDate"), { date });
}

export const CANCEL_MESSAGES = Object.freeze({
  ...englishDict("subCancelMsg_", ["cancelled", "resumed", "noSubscription", "cancelFailed", "resumeFailed"]),
  sessionExpired: SUBSCRIBE_MESSAGES.sessionExpired,
});
function cancelMessage(key) {
  return scopedMessage("subCancelMsg_", key);
}

async function runCancellationStep(op, messages, opts) {
  try {
    const result = await op();
    opts.onMessage(messages.ok, true);
    await opts.onDone(result);
  } catch (err) {
    if (isConflict(err)) return opts.onMessage(messages.conflict, false);
    if (isUnauthorized(err)) return opts.onMessage(cancelMessage("sessionExpired"), false);
    return opts.onMessage(messages.failed, false);
  }
}

export function wireCancelControls(els, { onMessage, onDone } = {}) {
  els.openBtn.addEventListener("click", () => {
    els.confirmPanel.hidden = false;
    els.openBtn.hidden = true;
  });
  els.abortBtn.addEventListener("click", () => {
    els.confirmPanel.hidden = true;
    els.openBtn.hidden = false;
  });
  let busy = false;
  function guardedStep(op, messages) {
    if (busy) return undefined;
    busy = true;
    return runCancellationStep(op, messages, { onMessage, onDone }).finally(() => {
      busy = false;
    });
  }
  els.confirmBtn.addEventListener("click", () =>
    guardedStep(startBillingCancel, {
      ok: cancelMessage("cancelled"),
      conflict: cancelMessage("noSubscription"),
      failed: cancelMessage("cancelFailed"),
    }),
  );
  els.resumeBtn.addEventListener("click", () =>
    guardedStep(startBillingResume, {
      ok: cancelMessage("resumed"),
      conflict: cancelMessage("noSubscription"),
      failed: cancelMessage("resumeFailed"),
    }),
  );
}

export const BILLING_STATUS = Object.freeze({
  NO_CARD: "no_card",
  NO_SUB: "no_sub",
  ACTIVE: "active",
  CANCELLED: "cancelled",
});

const BILLING_STATUS_BADGE_CLASS = Object.freeze({
  [BILLING_STATUS.NO_CARD]: "pending",
  [BILLING_STATUS.NO_SUB]: "pending",
  [BILLING_STATUS.ACTIVE]: "active",
  [BILLING_STATUS.CANCELLED]: "cancelled",
});

export function billingStatusKind({ hasCard, sub }) {
  if (sub.planSlug) return sub.cancelAtPeriodEnd ? BILLING_STATUS.CANCELLED : BILLING_STATUS.ACTIVE;
  return hasCard ? BILLING_STATUS.NO_SUB : BILLING_STATUS.NO_CARD;
}

export function billingStatusBadge(kind) {
  return Object.values(BILLING_STATUS).includes(kind) ? t(`subBadge_${kind}`) : "";
}

export function billingStatusBadgeClass(kind) {
  return BILLING_STATUS_BADGE_CLASS[kind] || "pending";
}

export function billingStatusText(kind, sub) {
  if (kind === BILLING_STATUS.ACTIVE) return subscriptionLine(sub);
  if (kind === BILLING_STATUS.CANCELLED) return `${planName(sub.planSlug)} — ${cancelStatusLine(sub)}`;
  if (kind === BILLING_STATUS.NO_CARD) return t("subNoCardText");
  return t("subNoSubText");
}

export function billingStatusHeadline(kind, sub) {
  if (kind === BILLING_STATUS.ACTIVE || kind === BILLING_STATUS.CANCELLED) return planName(sub.planSlug);
  return billingStatusBadge(kind);
}

export function billingStatusDetail(kind, sub) {
  if (kind === BILLING_STATUS.ACTIVE) {
    const date = renewDate(sub.currentPeriodEnd);
    return date ? fill(t("subRenews"), { date }) : "";
  }
  if (kind === BILLING_STATUS.CANCELLED) return cancelStatusLine(sub);
  return billingStatusText(kind, sub);
}

async function postNewsletterConsent(consent) {
  const res = await fetch("/api/self-service/newsletter-consent", {
    method: "POST",
    credentials: "same-origin",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ consent }),
  });
  if (!res.ok) {
    if (res.status === HTTP_UNAUTHORIZED) notifySessionExpired();
    let code;
    try {
      const body = await res.json();
      if (body && typeof body.error === "string") code = body.error;
    } catch {
    }
    throw new ApiError(res.status, `POST newsletter-consent -> ${res.status}`, { code });
  }
  return res.json();
}

export function newsletterConsentFrom(data) {
  const newsletter = (data && data.newsletter) || {};
  return newsletter.consent === true;
}

export function accountEmailFrom(data) {
  const email = data && data.accountEmail;
  return typeof email === "string" && email ? email : null;
}

export const NEWSLETTER_MESSAGES = Object.freeze({
  ...englishDict("subNlMsg_", ["optedIn", "optedOut", "failed"]),
  sessionExpired: SUBSCRIBE_MESSAGES.sessionExpired,
});
function newsletterMessage(key) {
  return scopedMessage("subNlMsg_", key);
}

export function wireNewsletterToggle(toggleEl, { onMessage } = {}) {
  toggleEl.addEventListener("change", async () => {
    const requested = toggleEl.checked;
    toggleEl.disabled = true;
    try {
      const result = await postNewsletterConsent(requested);
      toggleEl.checked = Boolean(result && result.newsletterConsent === true);
      onMessage(
        toggleEl.checked ? newsletterMessage("optedIn") : newsletterMessage("optedOut"),
        true,
      );
    } catch (err) {
      toggleEl.checked = !requested;
      onMessage(
        isUnauthorized(err) ? newsletterMessage("sessionExpired") : newsletterMessage("failed"),
        false,
      );
    } finally {
      toggleEl.disabled = false;
    }
  });
}

export function newsletterRecipientsFrom(data) {
  const list = data && data.newsletterRecipients;
  return Array.isArray(list) ? list : [];
}

export function hasPendingNewsletterRecipient(data) {
  return newsletterRecipientsFrom(data).some((r) => r && r.status === RECIPIENT_STATUS_PENDING);
}

export const NEWSLETTER_RECIPIENT_MESSAGES = Object.freeze({
  ...englishDict("subRcMsg_", ["added", "removed", "invalid_format", "duplicate", "cap_reached", "daily_limit", "failed"]),
  sessionExpired: SUBSCRIBE_MESSAGES.sessionExpired,
});
function newsletterRecipientMessage(key) {
  return scopedMessage("subRcMsg_", key);
}

function newsletterRecipientErrorText(err) {
  if (isUnauthorized(err)) return newsletterRecipientMessage("sessionExpired");
  const code = err instanceof ApiError ? err.code : undefined;
  if (code && Object.prototype.hasOwnProperty.call(NEWSLETTER_RECIPIENT_MESSAGES, code)) {
    return newsletterRecipientMessage(code);
  }
  return newsletterRecipientMessage("failed");
}

const RECIPIENT_STATUSES = Object.freeze(["pending", "confirmed"]);
export function newsletterRecipientStatusLabel(status) {
  return RECIPIENT_STATUSES.includes(status) ? t(`subRcStatus_${status}`) : status;
}
export function newsletterRecipientBadgeClass(status) {
  return status === "confirmed" ? "active" : "cancelled";
}

const RECIPIENT_STATUS_PENDING = "pending";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(doc, tag, attrs) {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [name, value] of attrs) node.setAttribute(name, value);
  return node;
}

function removeCross(doc) {
  const svg = svgEl(doc, "svg", [
    ["viewBox", "0 0 16 16"],
    ["aria-hidden", "true"],
    ["focusable", "false"],
  ]);
  svg.append(
    svgEl(doc, "path", [
      ["d", "M4 4 L12 12 M12 4 L4 12"],
      ["stroke", "currentColor"],
      ["stroke-width", "1.5"],
      ["stroke-linecap", "round"],
    ]),
  );
  return svg;
}

function recipientRow(doc, recipient, onRemove) {
  const li = el(doc, "li", "newsletter-recipient");
  const main = el(doc, "div", "newsletter-recipient__main");
  main.append(el(doc, "span", "newsletter-recipient__email", recipient.email));
  main.append(
    el(
      doc,
      "span",
      `billing-status-badge billing-status-badge--${newsletterRecipientBadgeClass(recipient.status)}`,
      newsletterRecipientStatusLabel(recipient.status),
    ),
  );
  const removeBtn = el(doc, "button", "newsletter-recipient__remove");
  removeBtn.type = "button";
  removeBtn.setAttribute("aria-label", t("subRcRemove"));
  removeBtn.append(removeCross(doc));
  removeBtn.addEventListener("click", () => onRemove(recipient.email, removeBtn));
  main.append(removeBtn);
  li.append(main);
  if (recipient.status === RECIPIENT_STATUS_PENDING) {
    li.append(el(doc, "p", "newsletter-form__hint", t("subRcPending")));
  }
  return li;
}

export function newsletterRecipientRows(doc, data, onRemove = () => {}) {
  const recipients = newsletterRecipientsFrom(data);
  if (!recipients.length) return [el(doc, "li", "data-empty", t("subRcEmpty"))];
  return recipients.map((r) => recipientRow(doc, r, onRemove));
}

export function wireNewsletterRecipientAdd(els, { onAdded, onMessage } = {}) {
  let busy = false;
  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy) return undefined;
    const email = els.input.value.trim();
    busy = true;
    els.addBtn.disabled = true;
    return addNewsletterRecipient(email)
      .then(async () => {
        els.input.value = "";
        onMessage(newsletterRecipientMessage("added"), true);
        await onAdded();
      })
      .catch((err) => onMessage(newsletterRecipientErrorText(err), false))
      .finally(() => {
        busy = false;
        els.addBtn.disabled = false;
      });
  });
}

export async function newsletterRecipientRemove(email, { onMessage, onRemoved } = {}) {
  try {
    await removeNewsletterRecipient(email);
    onMessage(newsletterRecipientMessage("removed"), true);
    await onRemoved();
  } catch (err) {
    onMessage(newsletterRecipientErrorText(err), false);
  }
}
