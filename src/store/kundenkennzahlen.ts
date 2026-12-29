import { MS_PER_DAY, MS_PER_HOUR } from "../utils/eingang.ts";

const TAGE_JE_WOCHE = 7;
const MS_JE_WOCHE = TAGE_JE_WOCHE * MS_PER_DAY;
const ERSTER_MONTAG_MS = Date.parse("2027-01-04T00:00:00.000Z");
const SPAETESTENS_NACH_STUNDEN = 47;

export interface Woche {
  beginn: Date;
  ende: Date;
}

export function letzteBeendeteWoche(jetzt: Date): Woche | null {
  const beendeteWochen = Math.floor((jetzt.getTime() - ERSTER_MONTAG_MS) / MS_JE_WOCHE);
  if (beendeteWochen < 1) return null;
  const endeMs = ERSTER_MONTAG_MS + beendeteWochen * MS_JE_WOCHE;
  return { beginn: new Date(endeMs - MS_JE_WOCHE), ende: new Date(endeMs) };
}

export function istReif({ ende, jetzt, offeneAnrufe }: { ende: Date; jetzt: Date; offeneAnrufe: number }): boolean {
  const seitEndeMs = jetzt.getTime() - ende.getTime();
  if (seitEndeMs < 0) return false;
  return offeneAnrufe === 0 || seitEndeMs >= SPAETESTENS_NACH_STUNDEN * MS_PER_HOUR;
}
