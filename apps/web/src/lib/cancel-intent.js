import { clearIntent, readFreshIntent, saveIntent } from "./intent-storage.js";

export { intentStorage } from "./intent-storage.js";

export const CANCEL_INTENT_HASH = "#kuendigen";
export const PORTAL_INTENT_HASH = "#kundenportal";
const STORAGE_KEY = "hermes.cancelIntent";

export function rememberCancelIntent(storage, now) {
  saveIntent(storage, STORAGE_KEY, { now });
}

export function clearCancelIntent(storage) {
  clearIntent(storage, STORAGE_KEY);
}

export function pendingIntent({ hash, storage, now }) {
  const viaLink = hash === CANCEL_INTENT_HASH || hash === PORTAL_INTENT_HASH;
  const viaLogin = !viaLink && readFreshIntent(storage, STORAGE_KEY, now) !== null;
  return { cancel: viaLogin || hash === CANCEL_INTENT_HASH, portal: hash === PORTAL_INTENT_HASH, viaLogin };
}
