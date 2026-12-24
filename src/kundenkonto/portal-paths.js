import { APP_PATH } from "../begriffe/app-pfad.ts";

export { APP_PATH };

export const LEGACY_PORTAL_PATH = "/tenant.html";

export const PORTAL_RETURN = `${APP_PATH}#abrechnung`;

export const CHECKOUT_RETURN = Object.freeze({
  CARD_OK: `${APP_PATH}?card=ok`,
  CARD_CANCELED: `${APP_PATH}?card=canceled`,
  CARD_ERROR: `${APP_PATH}?card=error`,
  SUB_OK: `${APP_PATH}?sub=ok`,
  SUB_FAILED: `${APP_PATH}?sub=failed`,
});

export const CHECKOUT_ROUTE = "/api/self-service/billing/checkout";

export function checkoutPath({ planSlug, sprache }) {
  return `${CHECKOUT_ROUTE}?${new URLSearchParams({ plan: planSlug, sprache })}`;
}

export function subscriptionReturnPath(result) {
  const succeeded = result.ok || result.reason === "already_subscribed";
  return succeeded ? CHECKOUT_RETURN.SUB_OK : CHECKOUT_RETURN.SUB_FAILED;
}

export const LOGIN_ALIAS_PATHS = Object.freeze(["/login", "/signin", "/sign-in"]);
export const APP_ALIAS_PATHS = Object.freeze(["/dashboard", "/account", "/portal", "/admin"]);
