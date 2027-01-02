const buildEnv = import.meta.env;
export const GATEWAY_URL =
  (buildEnv && buildEnv.PUBLIC_GATEWAY_URL) || process.env.PUBLIC_GATEWAY_URL;
if (!GATEWAY_URL) {
  throw new Error(
    "PUBLIC_GATEWAY_URL fehlt — Build absichtlich abgebrochen (fail-closed). " +
      "Ein relativer Default wuerde den Login-404 sofort zuruckbringen.",
  );
}

export const HOME_PATH = "/";
export const GERMAN_HOME_PATH = "/de/";

export const LOGIN_URL = `${GATEWAY_URL}/auth/login`;
export const ANMELDESTAND_URL = `${GATEWAY_URL}/api/self-service/billing/status`;

export const ACCOUNT_PATH = "/app";
export const PAYMENT_PAGE_PATH = "/app/bezahlen";
export const WISHES_PAGE_PATH = "/app/wuensche";
export const planCheckoutUrl = (slug, sprache) =>
  `${GATEWAY_URL}${PAYMENT_PAGE_PATH}?tarif=${slug}${sprache ? `&sprache=${sprache}` : ""}`;

export const COOKIE_CONSENT_URL = `${GATEWAY_URL}/api/cookie-consent`;

export const MINUTENVERBRAUCH_URL = `${GATEWAY_URL}/api/minutenverbrauch`;

export const WIDERRUF_URL = `${GATEWAY_URL}/api/widerruf`;

export const WUNSCH_URL = `${GATEWAY_URL}/api/wunsch`;

export const WIDERRUF_PREFILL_URL = `${WIDERRUF_URL}/angaben`;
export const WIDERRUF_UNDO_URL = `${WIDERRUF_URL}/rueckgaengig`;
export const WIDERRUF_PAGE_PATH = "/widerruf/";

export const CANCEL_PAGE_PATH = "/kuendigen/";
export const CANCEL_URL = `${GATEWAY_URL}${ACCOUNT_PATH}#kuendigen`;
