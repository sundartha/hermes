import { MS_PER_SECOND } from "./timer.ts";

export interface Wartespanne {
  von: string | null | undefined;
  bis: string | null | undefined;
}

const UHRENABWEICHUNG_MS = 1_000;

export function wartezeitS({ von, bis }: Wartespanne): number | null {
  const abstandMs = Date.parse(bis ?? "") - Date.parse(von ?? "");
  if (Number.isNaN(abstandMs) || abstandMs < -UHRENABWEICHUNG_MS) return null;
  return Math.max(0, abstandMs) / MS_PER_SECOND;
}
