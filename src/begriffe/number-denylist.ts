import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { E164, normNum } from "./rufnummern.ts";

const GESPERRTE_ARTEN: readonly unknown[] = ["PREMIUM_RATE", "SHARED_COST", "PERSONAL_NUMBER", "PAGER"];

export type Nummernsperre = { grund: "format" } | { grund: "denylist"; art: string };

export function nummernsperre(to: string): Nummernsperre | null {
  const nummer = E164.test(to) ? parsePhoneNumberFromString(to) : undefined;
  const unveraendertGelesen = nummer?.number === to;
  if (!unveraendertGelesen || !nummer.isValid()) return { grund: "format" };
  if (nummer.isNonGeographic()) return { grund: "denylist", art: "NON_GEOGRAPHIC" };
  const art = nummer.getType();
  return art && GESPERRTE_ARTEN.includes(art) ? { grund: "denylist", art } : null;
}

export function gemerkterAnrufer(from: unknown): string {
  const nummer = normNum(from);
  return nummernsperre(nummer) ? "" : nummer;
}
