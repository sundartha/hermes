import { APP_PATH } from "../begriffe/app-pfad.ts";

export { APP_PATH };

export const LEGACY_PORTAL_PATH = "/tenant.html";

export const PORTAL_RETURN = `${APP_PATH}#abrechnung`;

const NUMMER_PFAD = `${APP_PATH}/nummer`;
const BEZAHL_PFAD = `${APP_PATH}/bezahlen`;

export const CHECKOUT_RETURN = Object.freeze({
  CARD_OK: `${APP_PATH}?card=ok`,
  CARD_CANCELED: `${APP_PATH}?card=canceled`,
  CARD_ERROR: `${APP_PATH}?card=error`,
  SUB_OK: `${NUMMER_PFAD}?sub=ok`,
  SUB_FAILED: `${BEZAHL_PFAD}?sub=failed`,
  SUB_PENDING: `${NUMMER_PFAD}?sub=pending`,
  SUB_ACCOUNT_EXISTS: `${BEZAHL_PFAD}?sub=account_exists`,
});

export function bezahlseitenPfad(tarif) {
  return `${BEZAHL_PFAD}?${new URLSearchParams({ tarif })}`;
}

export function rueckkehrZiel(ziel, tarif) {
  return tarif ? `${ziel}&${new URLSearchParams({ tarif })}` : ziel;
}

export const LOGIN_ALIAS_PATHS = Object.freeze(["/login", "/signin", "/sign-in"]);
export const APP_ALIAS_PATHS = Object.freeze(["/dashboard", "/account", "/portal", "/admin"]);
