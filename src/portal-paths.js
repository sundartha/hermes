export const APP_PATH = "/app";

export const LEGACY_PORTAL_PATH = "/tenant.html";

export const PORTAL_RETURN = `${APP_PATH}#abrechnung`;

export const KUNDENPORTAL_PFAD = `${APP_PATH}#kundenportal`;

export const CHECKOUT_RETURN = Object.freeze({
  CARD_OK: `${APP_PATH}?card=ok`,
  CARD_CANCELED: `${APP_PATH}?card=canceled`,
  CARD_ERROR: `${APP_PATH}?card=error`,
  SUB_OK: `${APP_PATH}?sub=ok`,
  SUB_FAILED: `${APP_PATH}?sub=failed`,
});

export function subscriptionReturnPath(result) {
  const succeeded = result.ok || result.reason === "already_subscribed";
  return succeeded ? CHECKOUT_RETURN.SUB_OK : CHECKOUT_RETURN.SUB_FAILED;
}

export const LOGIN_ALIAS_PATHS = Object.freeze(["/login", "/signin", "/sign-in"]);
export const APP_ALIAS_PATHS = Object.freeze(["/dashboard", "/account", "/portal", "/admin"]);
