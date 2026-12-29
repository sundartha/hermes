import { PLAN_CATALOG } from "../plans.js";

export const TARIFE = PLAN_CATALOG;

const fewestMinutes = Math.min(...TARIFE.map((tarif) => tarif.includedMinutes));
const mostMinutes = Math.max(...TARIFE.map((tarif) => tarif.includedMinutes));

export const anteilDerMeistenMinuten = (tarif) => tarif.includedMinutes / mostMinutes;

export const vielfachesDerWenigstenMinuten = (tarif) => tarif.includedMinutes / fewestMinutes;

const ZEHNTEL = 10;
const DEZIMALZEICHEN = Object.freeze({ de: ",", en: "." });

export const malGeschrieben = (vielfaches, lang) => `${Math.round(vielfaches * ZEHNTEL) / ZEHNTEL}`.replace(".", DEZIMALZEICHEN[lang]);
