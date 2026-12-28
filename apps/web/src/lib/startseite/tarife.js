import { PLAN_CATALOG } from "../plans.js";
import { TARIFE_VORSCHAU } from "./tarife-vorschau.js";

const THREE = 3;
const previewOfComingPlans = import.meta.env?.PUBLIC_TARIFE_VORSCHAU === "1";
const previewOfMinutePacks = import.meta.env?.PUBLIC_ZUBUCHEN_VORSCHAU === "1";

export const TARIFE = previewOfComingPlans ? TARIFE_VORSCHAU : PLAN_CATALOG;
export const DREI_TARIFE = TARIFE.length === THREE;
export const MINUTEN_ZUBUCHBAR = previewOfMinutePacks;
export const SATZ_WENN_AUFGEBRAUCHT = MINUTEN_ZUBUCHBAR ? "tarif.aufgebrauchtZubuchbar" : "tarif.aufgebraucht";
export const KLASSE_WENN_AUFGEBRAUCHT = MINUTEN_ZUBUCHBAR ? "tarif-aufgebraucht zwei-saetze" : "tarif-aufgebraucht";

const mostMinutes = Math.max(...TARIFE.map((tarif) => tarif.includedMinutes));

export const anteilDerMeistenMinuten = (tarif) => tarif.includedMinutes / mostMinutes;
