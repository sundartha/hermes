import { PLAN_CATALOG } from "../plans.js";

export const TARIFE = PLAN_CATALOG;

const mostMinutes = Math.max(...TARIFE.map((tarif) => tarif.includedMinutes));

export const anteilDerMeistenMinuten = (tarif) => tarif.includedMinutes / mostMinutes;
