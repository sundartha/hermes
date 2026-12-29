import { ApiError, HTTP_UNAUTHORIZED, buyMinutePack } from "../../lib/api.js";
import { bankGibtFrei } from "./abo/bankfreigabe.js";

export const OUTCOME = Object.freeze({
  DONE: "done",
  PROCESSING: "processing",
  DECLINED: "declined",
  NOT_APPROVED: "not_approved",
  NO_PAYMENT_METHOD: "no_payment_method",
  CONSENT_OUTDATED: "consent_outdated",
  UNAVAILABLE: "unavailable",
  SIGNED_OUT: "signed_out",
  UNKNOWN: "unknown",
});

const NOTHING_CHARGED = Object.freeze({
  payment_failed: OUTCOME.DECLINED,
  payment_method_missing: OUTCOME.NO_PAYMENT_METHOD,
  consent_required: OUTCOME.CONSENT_OUTDATED,
  consent_outdated: OUTCOME.CONSENT_OUTDATED,
  packs_unavailable: OUTCOME.UNAVAILABLE,
  subscription_inactive: OUTCOME.UNAVAILABLE,
  cancellation_pending: OUTCOME.UNAVAILABLE,
  price_mismatch: OUTCOME.UNAVAILABLE,
  order_mismatch: OUTCOME.UNAVAILABLE,
  no_customer: OUTCOME.UNAVAILABLE,
  no_subscription: OUTCOME.UNAVAILABLE,
});

function outcomeOfError(error) {
  console.error("[minuten]", error);
  if (error instanceof ApiError && error.status === HTTP_UNAUTHORIZED) return { outcome: OUTCOME.SIGNED_OUT };
  const known = Object.hasOwn(NOTHING_CHARGED, error.code ?? "");
  return { outcome: known ? NOTHING_CHARGED[error.code] : OUTCOME.UNKNOWN, consent: error.body?.zustimmung };
}

export async function placeOrder(order) {
  let answer;
  try {
    answer = await buyMinutePack(order);
  } catch (error) {
    return outcomeOfError(error);
  }
  if (answer.status !== "requires_action") return { outcome: answer.status, minutes: answer.minutes };
  const approved = await bankGibtFrei(answer.publishableKey, answer.clientSecret);
  return approved ? placeOrder(order) : { outcome: OUTCOME.NOT_APPROVED };
}
