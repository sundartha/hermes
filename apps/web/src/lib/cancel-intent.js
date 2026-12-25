import { AUTH_STATE, BILLING_PORTAL_CANCEL_PATH, BILLING_PORTAL_PATH } from "./api.js";
import { clearIntent, readFreshIntent, saveIntent } from "./intent-storage.js";

export { intentStorage } from "./intent-storage.js";

export const CANCEL_INTENT_HASH = "#kuendigen";
export const PORTAL_INTENT_HASH = "#kundenportal";
const TARGET_BY_HASH = Object.freeze({
  [CANCEL_INTENT_HASH]: BILLING_PORTAL_CANCEL_PATH,
  [PORTAL_INTENT_HASH]: BILLING_PORTAL_PATH,
});
const KNOWN_TARGETS = Object.values(TARGET_BY_HASH);
const STORAGE_KEY = "hermes.cancelIntent";

export const CANCEL_INTENT_STEP = Object.freeze({
  NONE: "none",
  LOGIN: "login",
  OPEN: "open",
  DROP: "drop",
});

export function rememberCancelIntent(storage, now, target) {
  saveIntent(storage, STORAGE_KEY, { now, target });
}

export function clearCancelIntent(storage) {
  clearIntent(storage, STORAGE_KEY);
}

export function pendingCancelIntent({ hash, storage, now }) {
  if (Object.hasOwn(TARGET_BY_HASH, hash)) return { pending: true, viaLogin: false, target: TARGET_BY_HASH[hash] };
  const saved = readFreshIntent(storage, STORAGE_KEY, now);
  const fresh = KNOWN_TARGETS.includes(saved?.target);
  return { pending: fresh, viaLogin: fresh, target: fresh ? saved.target : null };
}

export function cancelIntentStep(authState, intent) {
  if (!intent.pending || authState === AUTH_STATE.ERROR) return CANCEL_INTENT_STEP.NONE;
  if (authState === AUTH_STATE.AUTHENTICATED) return CANCEL_INTENT_STEP.OPEN;
  if (authState === AUTH_STATE.ANONYMOUS && !intent.viaLogin) return CANCEL_INTENT_STEP.LOGIN;
  return CANCEL_INTENT_STEP.DROP;
}
