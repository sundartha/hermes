import { PLAN_CATALOG, formatTalkTimeRatio } from "../plans.js";

export { shareOfMostMinutes as anteilDerMeistenMinuten, formatTalkTimeRatio as malGeschrieben } from "../plans.js";

export const TARIFE = PLAN_CATALOG;

const SO_VIEL_WIE_DER_KLEINSTE = "1";

export const hatMehrAlsDerKleinste = (tarif) => formatTalkTimeRatio(tarif, "en") !== SO_VIEL_WIE_DER_KLEINSTE;
