import { t, STRINGS, getLang } from "./i18n.js";

export const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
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
  constructor(status, message, { code, next } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.next = next;
  }
}

async function readErrorInfo(res) {
  try {
    const body = await res.json();
    if (!body || typeof body !== "object") return {};
    return {
      code: typeof body.error === "string" ? body.error : undefined,
      next: typeof body.next === "string" ? body.next : undefined,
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

export async function startBillingSetupCheckout(plan, { widerrufBeginn = false } = {}) {
  const body = { plan, sprache: getLang() };
  if (plan !== undefined && widerrufBeginn) body.widerrufBeginn = true;
  const { url } = await apiRequest(BILLING_SETUP_CHECKOUT_PATH, { method: "POST", body });
  if (typeof url !== "string" || url === "")
    throw new ApiError(0, "billing setup-checkout: Antwort ohne url");
  return url;
}

export function startBillingCancel() {
  return apiRequest("/api/self-service/billing/cancel", { method: "POST", body: { sprache: getLang() } });
}
export function startBillingResume() {
  return apiRequest("/api/self-service/billing/resume", { method: "POST" });
}

export function fetchBillingStatus() {
  return apiRequest("/api/self-service/billing/status");
}

export function addNewsletterRecipient(email) {
  return apiRequest("/api/self-service/newsletter-recipients", { method: "POST", body: { email, sprache: getLang() } });
}
export function removeNewsletterRecipient(email) {
  return apiRequest("/api/self-service/newsletter-recipients", { method: "DELETE", body: { email } });
}

export function agentInfo(data) {
  const agent = (data && data.agent) || {};
  return {
    number: agent.number || "",
    owner: agent.owner || "",
    numberStatus: agent.numberStatus || "",
    numberStatusReason: agent.numberStatusReason || "",
  };
}

export const NUMBER_STATUS = Object.freeze({
  ACTIVE: "active",
  PROVISIONING: "provisioning",
  REQUESTED: "requested",
  FAILED: "failed",
  BLOCKED: "blocked",
  NONE: "none",
});

export function isNumberProvisioning(data) {
  const { numberStatus } = agentInfo(data);
  return numberStatus === NUMBER_STATUS.PROVISIONING || numberStatus === NUMBER_STATUS.REQUESTED;
}

export const NUMBER_POLL_INTERVAL_MS = 4000;
export const NUMBER_POLL_MAX_ATTEMPTS = 90;

export function shouldPollNumberStatus(result, attemptCount) {
  if (!result || result.state !== AUTH_STATE.AUTHENTICATED) return false;
  if (!isNumberProvisioning(result.data)) return false;
  return attemptCount < NUMBER_POLL_MAX_ATTEMPTS;
}

export function numberPlaceholderText(data) {
  if (isNumberProvisioning(data)) return t("dashNumSettingUp");
  const { numberStatus } = agentInfo(data);
  if (numberStatus === NUMBER_STATUS.FAILED) return t("dashNumFailed");
  if (numberStatus === NUMBER_STATUS.BLOCKED) return t("dashNumBlocked");
  return t("dashNumNone");
}

export const NUMBER_REASON = Object.freeze({
  PAYMENT_METHOD: "payment_method_unsuitable",
  RETRY_PENDING: "retry_pending",
  MANUAL: "manual_review",
});
export function numberStatusReason(data) {
  const reason = agentInfo(data).numberStatusReason;
  return typeof reason === "string" ? reason : "";
}

export function numberPlaceholderAction(data) {
  const { numberStatus } = agentInfo(data);
  if (numberStatus !== NUMBER_STATUS.FAILED) return null;
  const reason = numberStatusReason(data);
  if (reason && reason !== NUMBER_REASON.PAYMENT_METHOD) return null;
  return {
    label: t("dashNumFix"),
    href: BILLING_SETUP_CHECKOUT_PATH,
  };
}

const NUMBER_HINT_REASONS = Object.freeze(Object.values(NUMBER_REASON));
export function numberPlaceholderHint(data) {
  const reason = numberStatusReason(data);
  return NUMBER_HINT_REASONS.includes(reason) ? t(`dashNumHint_${reason}`) : "";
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
