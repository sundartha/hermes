import { CENTS_PER_EUR } from "../../begriffe/abrechnung.ts";
import { tokenCostUsd } from "./nutzung.js";

export function aiCostCents(tokens, cfg) {
  return Math.round(tokenCostUsd(tokens, cfg) * cfg.usdToEur * CENTS_PER_EUR);
}
