import { INCLUDED_MINUTES, PLAN_CATALOG } from "../plans.js";

export {
  shareOfMostTalkTime as anteilDerMeistenGespraechszeit,
  hasMoreTalkTime as hatMehrAlsDerKleinste,
  formatTalkTimeRatio as malGeschrieben,
} from "../plans.js";

export const TARIFE = Object.freeze(PLAN_CATALOG.map((plan) => Object.freeze({ ...plan, includedMinutes: INCLUDED_MINUTES[plan.slug] })));
