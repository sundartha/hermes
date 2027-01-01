import { t, getLang } from "./i18n.js";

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

export class ApiError extends Error {
  constructor(status, message, { code, body } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function readErrorInfo(res) {
  try {
    const body = await res.json();
    if (!body || typeof body !== "object") return {};
    return {
      code: typeof body.error === "string" ? body.error : undefined,
      body,
    };
  } catch {
    return {};
  }
}

async function apiRequest(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  const options = { method, credentials: "same-origin", headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const res = await fetch(path, options);
  if (!res.ok) {
    const info = await readErrorInfo(res);
    throw new ApiError(res.status, `${method} ${path} -> ${res.status}`, info);
  }
  return res.status === HTTP_NO_CONTENT ? null : res.json();
}

export function fetchTenantState() {
  return apiRequest(`/api/self-service/state?sprache=${encodeURIComponent(getLang())}`);
}

export async function logout(auswahl) {
  const result = await apiRequest("/auth/logout", { method: "POST", body: auswahl });
  return result && typeof result.logoutUrl === "string" ? result.logoutUrl : null;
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

export function fetchUpgradePreview(plan) {
  return apiRequest(`${SUBSCRIPTION_PATH}/upgrade-preview?plan=${encodeURIComponent(plan)}`);
}

export function upgradeSubscription({ plan, prorationDate, creditCents, liftsCancellation }) {
  return apiRequest(`${SUBSCRIPTION_PATH}/upgrade`, { method: "POST", body: { plan, prorationDate, creditCents, liftsCancellation } });
}

export function downgradeSubscription({ plan, liftsCancellation }) {
  return apiRequest(`${SUBSCRIPTION_PATH}/downgrade`, { method: "POST", body: { plan, liftsCancellation } });
}

export function keepPlan(plan) {
  return apiRequest(`${SUBSCRIPTION_PATH}/keep-pro`, { method: "POST", body: { plan } });
}

export function buyMinutePack({ paket, auftrag, fassung }) {
  const body = { paket, auftrag, sprache: getLang(), zustimmung: { fassung } };
  return apiRequest("/api/self-service/billing/minute-packs", { method: "POST", body });
}

const PAYMENT_METHOD_PATH = "/api/self-service/billing/payment-method";

export function startPaymentMethodSetup() {
  return apiRequest(PAYMENT_METHOD_PATH, { method: "POST" });
}

export function confirmPaymentMethod({ setupIntentId, announcedCents }) {
  return apiRequest(`${PAYMENT_METHOD_PATH}/confirm`, { method: "POST", body: { setupIntentId, announcedCents } });
}

export function abortUpgrade(plan) {
  return apiRequest(`${SUBSCRIPTION_PATH}/abort-upgrade`, { method: "POST", body: { plan } });
}

export function fetchPlans() {
  return apiRequest("/api/plans");
}

export function startCheckoutSession(plan) {
  const body = { plan, sprache: getLang() };
  return apiRequest("/api/self-service/billing/checkout-session", { method: "POST", body });
}

const purchaseBody = ({ kasse, email, fassung }) => ({ kasse, email, sprache: getLang(), zustimmung: { fassung } });

export function checkPurchase(purchase) {
  return apiRequest("/api/self-service/billing/checkout-pruefung", { method: "POST", body: purchaseBody(purchase) });
}

export function confirmCheckoutReady(purchase) {
  return apiRequest("/api/self-service/billing/checkout-bereit", { method: "POST", body: purchaseBody(purchase) });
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
  NONE: "none",
});

function isNumberProvisioning(data) {
  const { numberStatus } = agentInfo(data);
  return numberStatus === NUMBER_STATUS.PROVISIONING;
}

const NUMBER_POLL_INTERVAL_MS = 4000;
const NUMBER_POLL_SLOW_INTERVAL_MS = 30_000;
const NUMBER_POLL_MAX_ATTEMPTS = 90;

const RUNNING_ZUSTAENDE = Object.freeze(["aktiv", "zahlung_offen"]);

export function hasRunningSubscription(data) {
  return RUNNING_ZUSTAENDE.includes(data?.subscription?.zustand);
}

export function pollDelayMs(attempt) {
  return attempt <= NUMBER_POLL_MAX_ATTEMPTS ? NUMBER_POLL_INTERVAL_MS : NUMBER_POLL_SLOW_INTERVAL_MS;
}

export function numberPollDelayMs(data, attempt) {
  if (data?.handyFenster) return NUMBER_POLL_INTERVAL_MS;
  if (!hasRunningSubscription(data) || agentInfo(data).numberStatus === NUMBER_STATUS.ACTIVE) return null;
  return pollDelayMs(attempt);
}

export function numberPlaceholderText(data) {
  const { numberStatus, numberStatusText } = agentInfo(data);
  if (numberStatusText) return numberStatusText;
  if (isNumberProvisioning(data)) return t("dashNumSettingUp");
  if (numberStatus === NUMBER_STATUS.FAILED) return t("dashNumFailed");
  return t("dashNumNone");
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

export const CALL_DIRECTION = Object.freeze({ INBOUND: "inbound", OUTBOUND: "outbound" });

function listFrom(data, key) {
  const value = data && data[key];
  return Array.isArray(value) ? value : [];
}
export const callsFrom = (data) => listFrom(data, "calls");
export const minutePacksFrom = (data) => data?.minutePacks ?? null;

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

const CALL_STATUS_KINDS = Object.freeze(["active", "completed", "cancelled", "failed"]);
export function callStatusKind(call) {
  const status = (call && call.status) || "";
  return CALL_STATUS_KINDS.includes(status) ? status : "failed";
}

const TRANSCRIPT_ROLE_AGENT = "agent";

export function transcriptFrom(call) {
  const t = call && call.transcript;
  return Array.isArray(t) ? t : [];
}

export function isAgentTurn(turn) {
  return Boolean(turn) && turn.role === TRANSCRIPT_ROLE_AGENT;
}

export function callSummary(call) {
  const summary = call && call.summary;
  return typeof summary === "string" ? summary : "";
}

const PRIVATE_NUMBER_PATH = "/api/self-service/private-number";

export function connectPhone() {
  return apiRequest(`${PRIVATE_NUMBER_PATH}/connect`, { method: "POST" });
}

export function confirmPhone(privateNumber) {
  return apiRequest(`${PRIVATE_NUMBER_PATH}/confirm`, { method: "POST", body: { privateNumber } });
}

export function removePhone() {
  return apiRequest(`${PRIVATE_NUMBER_PATH}/remove`, { method: "POST" });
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

const WISHES_PATH = "/api/admin/wuensche";

export function fetchWishes(before) {
  return apiRequest(before ? `${WISHES_PATH}?vor=${encodeURIComponent(before)}` : WISHES_PATH);
}

export function deleteWish(id) {
  return apiRequest(`${WISHES_PATH}/${encodeURIComponent(id)}/loeschen`, { method: "POST" });
}
