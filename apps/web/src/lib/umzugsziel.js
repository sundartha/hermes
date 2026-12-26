import { CANCEL_INTENT_HASH, PORTAL_INTENT_HASH } from "./cancel-intent.js";
import { PAYMENT_PAGE_PATH } from "./routes.js";

const KUNDENBEREICH = /^(?:\/neu)?\/app\/?$/;
const NEUER_ANKER = new Map([
  [CANCEL_INTENT_HASH, CANCEL_INTENT_HASH],
  [PORTAL_INTENT_HASH, PORTAL_INTENT_HASH],
  ["#abrechnung", PORTAL_INTENT_HASH],
]);

export function umzugsziel(adresse, { website, gateway }) {
  const { origin, pathname, search, hash } = new URL(adresse);
  if (origin === website && website !== gateway) return `${gateway}${pathname}${search}${hash}`;
  if (!KUNDENBEREICH.test(pathname) || !NEUER_ANKER.has(hash)) return null;
  return `${PAYMENT_PAGE_PATH}${NEUER_ANKER.get(hash)}`;
}
