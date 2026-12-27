import { clearIntent, intentStorage, readFreshIntent, saveIntent } from "./intent-storage.js";

const RETURN_PARAMS = ["sub", "tarif"];
const STORAGE_KEY = "hermes.paymentReturn";

const isPending = (search) => new URLSearchParams(search).get("sub") === "pending";

export function rememberPaymentReturn() {
  saveIntent(intentStorage(), STORAGE_KEY, { now: Date.now(), search: location.search });
}

function restoreAfterSignIn() {
  const remembered = readFreshIntent(intentStorage(), STORAGE_KEY, Date.now());
  clearIntent(intentStorage(), STORAGE_KEY);
  if (!remembered || location.search || !isPending(remembered.search)) return;
  history.replaceState(history.state, "", location.pathname + remembered.search + location.hash);
}

export function returnsFromPendingPayment() {
  restoreAfterSignIn();
  return isPending(location.search);
}

export function removePaymentReturnFromAddress() {
  const address = new URL(location.href);
  if (!RETURN_PARAMS.some((name) => address.searchParams.has(name))) return;
  for (const name of RETURN_PARAMS) address.searchParams.delete(name);
  history.replaceState(history.state, "", address);
}
