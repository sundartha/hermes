import { PLAN_CATALOG } from "../plans.js";
import { TARIFE_VORSCHAU } from "./tarife-vorschau.js";

const THREE = 3;
const previewOfComingPlans = import.meta.env?.PUBLIC_TARIFE_VORSCHAU === "1";

export const TARIFE = previewOfComingPlans ? TARIFE_VORSCHAU : PLAN_CATALOG;
export const DREI_TARIFE = TARIFE.length === THREE;

const mostMinutes = Math.max(...TARIFE.map((tarif) => tarif.includedMinutes));

export const anteilDerMeistenMinuten = (tarif) => tarif.includedMinutes / mostMinutes;
