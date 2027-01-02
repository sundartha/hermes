import { APP_PATH } from "../begriffe/eingang.ts";

export { APP_PATH };

export const LEGACY_PORTAL_PATH = "/tenant.html";

const BEZAHL_PFAD = `${APP_PATH}/bezahlen`;

export const CHECKOUT_RETURN = Object.freeze({
  SUB_OK: `${APP_PATH}?sub=ok`,
  SUB_FAILED: `${BEZAHL_PFAD}?sub=failed`,
  SUB_PENDING: `${APP_PATH}?sub=pending`,
  SUB_ACCOUNT_EXISTS: `${BEZAHL_PFAD}?sub=account_exists`,
});

export function bezahlseitenPfad(auswahl: { tarif?: string; gutschein?: string }): string {
  return `${BEZAHL_PFAD}?${new URLSearchParams(auswahl).toString()}`;
}

export function rueckkehrZiel(ziel: string, tarif: string | null | undefined): string {
  return tarif ? `${ziel}&${new URLSearchParams({ tarif }).toString()}` : ziel;
}

export const LOGIN_ALIAS_PATHS = Object.freeze(["/login", "/signin", "/sign-in"]);
export const APP_ALIAS_PATHS = Object.freeze(["/dashboard", "/account", "/portal", "/admin"]);
