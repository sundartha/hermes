import { t, STRINGS, getLang } from "./i18n.js";

export const HTTP_UNAUTHORIZED = 401;
export const HTTP_FORBIDDEN = 403;
const HTTP_NO_CONTENT = 204;
export const HTTP_CONFLICT = 409;

export const AUTH_STATE = Object.freeze({
  AUTHENTICATED: "authenticated",
  ANONYMOUS: "anonymous",
  PENDING: "pending",
  ERROR: "error",
});

export const AUTH_EVENT = "hermes:authstate";

export const SESSION_EXPIRED_EVENT = "hermes:session-expired";

export function notifySessionExpired() {
  if (typeof document === "undefined") return;
  document.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
}

export class ApiError extends Error {
  constructor(status, message, { code, next, body } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.next = next;
    this.body = body;
  }
}

async function readErrorInfo(res) {
  try {
    const body = await res.json();
    if (!body || typeof body !== "object") return {};
    return {
      code: typeof body.error === "string" ? body.error : undefined,
      next: typeof body.next === "string" ? body.next : undefined,
      body,
    };
  } catch {
    return {};
  }
}

async function apiRequest(path, { method = "GET", parseJson = true, body } = {}) {
  const headers = { Accept: "application/json" };
  const options = { method, credentials: "same-origin", headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const res = await fetch(path, options);
  if (!res.ok) {
    if (res.status === HTTP_UNAUTHORIZED) notifySessionExpired();
    const info = await readErrorInfo(res);
    throw new ApiError(res.status, `${method} ${path} -> ${res.status}`, info);
  }
  if (!parseJson) return null;
  return res.status === HTTP_NO_CONTENT ? null : res.json();
}

export function fetchTenantState() {
  return apiRequest(`/api/self-service/state?sprache=${encodeURIComponent(getLang())}`);
}

export async function logout() {
  const result = await apiRequest("/auth/logout", { method: "POST" });
  return result && typeof result.logoutUrl === "string" ? result.logoutUrl : null;
}

export const BILLING_SETUP_CHECKOUT_PATH = "/api/self-service/billing/setup-checkout";
export const BILLING_PORTAL_PATH = "/api/self-service/billing/portal";
export const BILLING_PORTAL_CANCEL_PATH = `${BILLING_PORTAL_PATH}?ziel=kuendigen`;
export const BILLING_PORTAL_PRO_PATH = `${BILLING_PORTAL_PATH}?ziel=pro`;

export async function startBillingSetupCheckout(plan) {
  const body = { plan, sprache: getLang() };
  const { url } = await apiRequest(BILLING_SETUP_CHECKOUT_PATH, { method: "POST", body });
  if (typeof url !== "string" || url === "")
    throw new ApiError(0, "billing setup-checkout: Antwort ohne url");
  return url;
}

const SUBSCRIPTION_PATH = "/api/self-service/billing/subscription";

export function fetchSubscription() {
  return apiRequest(SUBSCRIPTION_PATH);
}

export function cancelSubscription() {
  return apiRequest(`${SUBSCRIPTION_PATH}/cancel`, { method: "POST" });
}

export function resumeSubscription() {
  return apiRequest(`${SUBSCRIPTION_PATH}/resume`, { method: "POST" });
}

export function fetchUpgradePreview() {
  return apiRequest(`${SUBSCRIPTION_PATH}/upgrade-preview`);
}

export function upgradeSubscription({ prorationDate, liftsCancellation }) {
  return apiRequest(`${SUBSCRIPTION_PATH}/upgrade`, { method: "POST", body: { prorationDate, liftsCancellation } });
}

export function downgradeSubscription(liftsCancellation) {
  return apiRequest(`${SUBSCRIPTION_PATH}/downgrade`, { method: "POST", body: { liftsCancellation } });
}

export function keepPro() {
  return apiRequest(`${SUBSCRIPTION_PATH}/keep-pro`, { method: "POST" });
}

const PAYMENT_METHOD_PATH = "/api/self-service/billing/payment-method";

export function startPaymentMethodSetup() {
  return apiRequest(PAYMENT_METHOD_PATH, { method: "POST" });
}

export function confirmPaymentMethod({ setupIntentId, announcedCents }) {
  return apiRequest(`${PAYMENT_METHOD_PATH}/confirm`, { method: "POST", body: { setupIntentId, announcedCents } });
}

export function abortUpgrade() {
  return apiRequest(`${SUBSCRIPTION_PATH}/abort-upgrade`, { method: "POST" });
}

export function fetchPlans() {
  return apiRequest("/api/plans");
}

export function startCheckoutSession(plan) {
  const body = { plan, sprache: getLang() };
  return apiRequest("/api/self-service/billing/checkout-session", { method: "POST", body });
}

export function confirmCheckoutReady({ kasse, email, fassung }) {
  const body = { kasse, email, sprache: getLang(), zustimmung: { fassung } };
  return apiRequest("/api/self-service/billing/checkout-bereit", { method: "POST", body });
}

export function changeAccountEmail(email) {
  return apiRequest("/api/self-service/konto-email", { method: "POST", body: { email } });
}

export function fetchBillingStatus() {
  return apiRequest(`/api/self-service/billing/status?sprache=${encodeURIComponent(getLang())}`);
}

export function agentInfo(data) {
  const agent = (data && data.agent) || {};
  return {
    number: agent.number || "",
    owner: agent.owner || "",
    numberStatus: agent.numberStatus || "",
    numberStatusText: agent.numberStatusText || "",
    numberCountry: agent.numberCountry || "",
  };
}

const US_NUMBER = /^\+1(\d{3})(\d{3})(\d{4})$/;

export const shownNumber = (number) => number.replace(US_NUMBER, "+1 $1 $2 $3");

export const NUMBER_STATUS = Object.freeze({
  ACTIVE: "active",
  PROVISIONING: "provisioning",
  FAILED: "failed",
  BLOCKED: "blocked",
  NONE: "none",
});

export function isNumberProvisioning(data) {
  const { numberStatus } = agentInfo(data);
  return numberStatus === NUMBER_STATUS.PROVISIONING;
}

export const NUMBER_POLL_INTERVAL_MS = 4000;
export const NUMBER_POLL_SLOW_INTERVAL_MS = 30_000;
export const NUMBER_POLL_MAX_ATTEMPTS = 90;

export const RUNNING_ZUSTAENDE = Object.freeze(["aktiv", "zahlung_offen"]);

export function hasRunningSubscription(data) {
  return RUNNING_ZUSTAENDE.includes(data?.subscription?.zustand);
}

export function pollDelayMs(attempt) {
  return attempt <= NUMBER_POLL_MAX_ATTEMPTS ? NUMBER_POLL_INTERVAL_MS : NUMBER_POLL_SLOW_INTERVAL_MS;
}

export function numberPollDelayMs(data, attempt) {
  if (!hasRunningSubscription(data) || agentInfo(data).numberStatus === NUMBER_STATUS.ACTIVE) return null;
  return pollDelayMs(attempt);
}

export function shouldPollNumberStatus(result, attemptCount) {
  if (!result || result.state !== AUTH_STATE.AUTHENTICATED) return false;
  if (!isNumberProvisioning(result.data)) return false;
  return attemptCount < NUMBER_POLL_MAX_ATTEMPTS;
}

export function numberPlaceholderText(data) {
  const { numberStatus, numberStatusText } = agentInfo(data);
  if (numberStatusText) return numberStatusText;
  if (isNumberProvisioning(data)) return t("dashNumSettingUp");
  if (numberStatus === NUMBER_STATUS.FAILED) return t("dashNumFailed");
  if (numberStatus === NUMBER_STATUS.BLOCKED) return t("dashNumBlocked");
  return t("dashNumNone");
}

export function cardStatus(data) {
  const present = typeof (data && data.hasCard) === "boolean";
  return { present, hasCard: present ? data.hasCard : false };
}

export function subscriptionFrom(data) {
  const sub = (data && data.subscription) || {};
  return {
    planSlug: sub.planSlug || "",
    currentPeriodEnd: sub.currentPeriodEnd || 0,
    cancelAtPeriodEnd: !!sub.cancelAtPeriodEnd,
  };
}

export function quotaFrom(data) {
  const quota = data && data.quota;
  if (
    !quota ||
    typeof quota.includedMinutes !== "number" ||
    typeof quota.remainingMinutes !== "number"
  ) {
    return null;
  }
  return { includedMinutes: quota.includedMinutes, remainingMinutes: quota.remainingMinutes };
}

export function numberSetupFeeFrom(data) {
  const cents = data && data.numberSetupFeeCents;
  if (typeof cents !== "number" || !Number.isFinite(cents) || cents <= 0) return null;
  return { amountCents: cents, currency: (data && data.currency) || "eur" };
}

export const CALL_DIRECTION = Object.freeze({ INBOUND: "inbound", OUTBOUND: "outbound" });

function listFrom(data, key) {
  const value = data && data[key];
  return Array.isArray(value) ? value : [];
}
export const callsFrom = (data) => listFrom(data, "calls");

export function isAgentLive(data) {
  return callsFrom(data).some((c) => c && c.status === "active");
}

export function callCounterparty(call) {
  const c = call || {};
  const value = c.direction === CALL_DIRECTION.OUTBOUND ? c.to : c.from;
  return value || "";
}

const DIALABLE = /^\+?[\d\s()./-]*\d[\d\s()./-]*$/;

export function counterpartyNumber(call) {
  const value = callCounterparty(call);
  return DIALABLE.test(value) ? shownNumber(value) : "";
}

export function callSubtitle(call) {
  const c = call || {};
  if (c.goal) return c.goal;
  return c.direction === CALL_DIRECTION.INBOUND
    ? t("dashCallInbound")
    : t("dashCallOutbound");
}

const CALL_STATUS_KINDS = Object.freeze(["active", "completed", "cancelled", "failed"]);
export function callStatusLabel(call) {
  return t(`dashCallStatus_${callStatusKind(call)}`);
}

export function callStatusKind(call) {
  const status = (call && call.status) || "";
  return CALL_STATUS_KINDS.includes(status) ? status : "failed";
}

export const TRANSCRIPT_ROLE_AGENT = "agent";

export function transcriptFrom(call) {
  const t = call && call.transcript;
  return Array.isArray(t) ? t : [];
}

export function isAgentTurn(turn) {
  return Boolean(turn) && turn.role === TRANSCRIPT_ROLE_AGENT;
}

export function turnRoleLabel(turn) {
  const role = (turn && turn.role) || "";
  return t(role === TRANSCRIPT_ROLE_AGENT ? "dashRole_agent" : "dashRole_caller");
}

const TIME_PART_WIDTH = 2;

function padTimePart(value) {
  return String(value).padStart(TIME_PART_WIDTH, "0");
}

export function turnTimeLabel(turn) {
  const timestamp = turn && turn.at;
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${padTimePart(date.getHours())}:${padTimePart(date.getMinutes())}`;
}

export function callSummary(call) {
  const summary = call && call.summary;
  return typeof summary === "string" ? summary : "";
}

export const SETTINGS_FREE_FIELDS = Object.freeze(["agentName", "agentStyle"]);

export const SETTINGS_RESTRICT_ONLY_FIELDS = Object.freeze(["allowPersonalData", "allowBankData"]);

export const SETTINGS_PERMISSION_TOGGLES = Object.freeze(
  ["allowPersonalData", "allowBankData"].map((key) =>
    Object.freeze({ key, label: STRINGS.en[`dashPermLabel_${key}`], hint: STRINGS.en[`dashPermHint_${key}`] }),
  ),
);

export function settingsPermissionLabel(key) {
  return SETTINGS_PERMISSION_TOGGLES.some((toggle) => toggle.key === key) ? t(`dashPermLabel_${key}`) : key;
}
export function settingsPermissionHint(key) {
  return SETTINGS_PERMISSION_TOGGLES.some((toggle) => toggle.key === key) ? t(`dashPermHint_${key}`) : "";
}

export const PERSONA_STYLE_LABELS = Object.freeze({
  "warm-persoenlich": "Warm and personal",
  "formell-professionell": "Formal and professional",
});

const PERSONA_STYLE_DEFAULT_OPTION = Object.freeze({ value: "", label: "Default (neutral)" });

function personaStyleLabel(id) {
  return Object.prototype.hasOwnProperty.call(PERSONA_STYLE_LABELS, id)
    ? PERSONA_STYLE_LABELS[id]
    : id;
}

export function personaStyleOptions(data) {
  const ids = data && data.personaStyleIds;
  if (!Array.isArray(ids)) return null;
  return [
    PERSONA_STYLE_DEFAULT_OPTION,
    ...ids.map((id) => ({ value: id, label: personaStyleLabel(id) })),
  ];
}

export function settingsFrom(data) {
  const settings = (data && data.settings) || {};
  const templates = data && data.greetingTemplates;
  return { settings, greetingTemplates: Array.isArray(templates) ? templates : [] };
}

export function buildSettingsPatch(form) {
  const src = form || {};
  const patch = {};
  if (src.greeting !== undefined) patch.greeting = String(src.greeting ?? "");
  for (const key of SETTINGS_FREE_FIELDS) {
    if (src[key] === undefined) continue;
    patch[key] = String(src[key] ?? "");
  }
  for (const { key } of SETTINGS_PERMISSION_TOGGLES) {
    if (src[key] === undefined) continue;
    patch[key] = Boolean(src[key]);
  }
  return patch;
}

function isSavedAsRequested(savedValue, requestedValue) {
  return savedValue === requestedValue || (savedValue === null && requestedValue === "");
}

export function settingsOutcome(patch, savedSettings) {
  const saved = savedSettings || {};
  const changed = [];
  const rejected = [];
  for (const [key, value] of Object.entries(patch || {})) {
    if (isSavedAsRequested(saved[key], value)) changed.push(key);
    else rejected.push(key);
  }
  return { changed, rejected };
}

export function saveSettings(patch) {
  return apiRequest("/api/self-service/settings", { method: "POST", body: patch });
}

function maskedPrivateNumberFrom(data) {
  const value = data && data.privateNumber;
  return typeof value === "string" ? value : "";
}

export function privateNumberStatusText(data) {
  const masked = maskedPrivateNumberFrom(data);
  return masked ? `${t("dashPrivPrefix")}${masked}` : t("dashPrivNone");
}

export const ERROR_INVALID_PRIVATE_NUMBER = "invalid_private_number";

export function privateNumberMessage(key) {
  return t(`dashPrivMsg_${key}`);
}

export function savePrivateNumber(privateNumber) {
  return apiRequest("/api/self-service/private-number", {
    method: "POST",
    body: { privateNumber: String(privateNumber ?? "") },
  });
}

export async function loadAuthState() {
  try {
    const data = await fetchTenantState();
    return { state: AUTH_STATE.AUTHENTICATED, data };
  } catch (err) {
    if (err instanceof ApiError && err.status === HTTP_UNAUTHORIZED) {
      return { state: AUTH_STATE.ANONYMOUS, data: null };
    }
    if (err instanceof ApiError && err.status === HTTP_FORBIDDEN) {
      return { state: AUTH_STATE.PENDING, data: null };
    }
    return { state: AUTH_STATE.ERROR, data: null };
  }
}
