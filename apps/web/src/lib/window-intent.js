import { clearIntent, intentStorage, readFreshIntent, saveIntent } from "./intent-storage.js";

export const SUBSCRIPTION_HASH = "#abo";
export const CANCEL_HASH = "#kuendigen";
const WINDOW_BY_HASH = new Map([
  [SUBSCRIPTION_HASH, SUBSCRIPTION_HASH],
  [CANCEL_HASH, CANCEL_HASH],
  ["#kundenportal", SUBSCRIPTION_HASH],
  ["#abrechnung", SUBSCRIPTION_HASH],
]);
const STORAGE_KEY = "hermes.windowIntent";

export const windowFor = (hash) => WINDOW_BY_HASH.get(hash) ?? null;

export function rememberWindow(wanted) {
  saveIntent(intentStorage(), STORAGE_KEY, { now: Date.now(), wanted });
}

export const rememberedWindow = () => windowFor(readFreshIntent(intentStorage(), STORAGE_KEY, Date.now())?.wanted);

export const forgetWindow = () => clearIntent(intentStorage(), STORAGE_KEY);
