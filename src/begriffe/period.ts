import type { KundenAbo } from "./mandant.ts";
import { oneMonthBack, MS_PER_SECOND } from "../utils/eingang.ts";

export { MS_PER_SECOND } from "../utils/eingang.ts";

type PeriodSeconds = { [Feld in "currentPeriodStart" | "currentPeriodEnd"]?: KundenAbo[Feld] | undefined };

export function periodStartFromEnd(endSec: number): Date {
  return oneMonthBack(new Date(endSec * MS_PER_SECOND));
}

export function resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd }: PeriodSeconds = {}): string | null {
  if (currentPeriodStart != null)
    return new Date(currentPeriodStart * MS_PER_SECOND).toISOString();
  if (currentPeriodEnd != null) return periodStartFromEnd(currentPeriodEnd).toISOString();
  return null;
}
