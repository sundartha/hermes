import { AUTH_STATE, BILLING_PORTAL_CANCEL_PATH, BILLING_PORTAL_PATH } from "./api.js";

export const CANCEL_INTENT_HASH = "#kuendigen";
export const PORTAL_INTENT_HASH = "#kundenportal";
const TARGET_BY_HASH = Object.freeze({
  [CANCEL_INTENT_HASH]: BILLING_PORTAL_CANCEL_PATH,
  [PORTAL_INTENT_HASH]: BILLING_PORTAL_PATH,
});
const KNOWN_TARGETS = Object.values(TARGET_BY_HASH);
const STORAGE_KEY = "hermes.cancelIntent";

const MS_PER_MINUTE = 60_000;
const INTENT_TTL_MINUTES = 15;
const INTENT_TTL_MS = INTENT_TTL_MINUTES * MS_PER_MINUTE;

export const CANCEL_INTENT_STEP = Object.freeze({
  NONE: "none",
  LOGIN: "login",
  OPEN: "open",
  DROP: "drop",
});

export function intentStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function readSaved(storage) {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function rememberCancelIntent(storage, now, target) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify({ at: now, target }));
  } catch {
  }
}

export function clearCancelIntent(storage) {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
  }
}

export function pendingCancelIntent({ hash, storage, now }) {
  if (Object.hasOwn(TARGET_BY_HASH, hash)) return { pending: true, viaLogin: false, target: TARGET_BY_HASH[hash] };
  const saved = readSaved(storage);
  const fresh = Number.isFinite(saved?.at) && now - saved.at <= INTENT_TTL_MS && KNOWN_TARGETS.includes(saved.target);
  return { pending: fresh, viaLogin: fresh, target: fresh ? saved.target : null };
}

export function cancelIntentStep(authState, intent) {
  if (!intent.pending || authState === AUTH_STATE.ERROR) return CANCEL_INTENT_STEP.NONE;
  if (authState === AUTH_STATE.AUTHENTICATED) return CANCEL_INTENT_STEP.OPEN;
  if (authState === AUTH_STATE.ANONYMOUS && !intent.viaLogin) return CANCEL_INTENT_STEP.LOGIN;
  return CANCEL_INTENT_STEP.DROP;
}
