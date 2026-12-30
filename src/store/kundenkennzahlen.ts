import { MS_PER_DAY, MS_PER_HOUR } from "../utils/eingang.ts";

const TAGE_JE_WOCHE = 7;
const MS_JE_WOCHE = TAGE_JE_WOCHE * MS_PER_DAY;
export const ZAEHLBEGINN = new Date("2027-01-04T00:00:00.000Z");
const FRUEHESTENS_NACH_STUNDEN = 1;
const SPAETESTENS_NACH_STUNDEN = 47;

export interface Woche {
  beginn: Date;
  ende: Date;
}

export const utcTag = (zeitpunkt: Date): string => zeitpunkt.toISOString().slice(0, "JJJJ-MM-TT".length);

interface Zeitraumlage {
  zaehlbeginn: Date;
  jetzt: Date;
  aufbewahrungTage: number;
  erledigt: string[];
}

export function offeneWochen({ zaehlbeginn, jetzt, aufbewahrungTage, erledigt }: Zeitraumlage): Woche[] {
  const beendete = Math.max(0, Math.floor((jetzt.getTime() - zaehlbeginn.getTime()) / MS_JE_WOCHE));
  const anrufeAbMs = aufbewahrungTage > 0 ? jetzt.getTime() - aufbewahrungTage * MS_PER_DAY : -Infinity;
  return Array.from({ length: beendete }, (_leer, nummer) => {
    const beginnMs = zaehlbeginn.getTime() + nummer * MS_JE_WOCHE;
    return { beginn: new Date(beginnMs), ende: new Date(beginnMs + MS_JE_WOCHE) };
  }).filter(({ beginn }) => beginn.getTime() >= anrufeAbMs && !erledigt.includes(utcTag(beginn)));
}

export function istReif({ ende, jetzt, offeneAnrufe }: { ende: Date; jetzt: Date; offeneAnrufe: number }): boolean {
  const seitEndeMs = jetzt.getTime() - ende.getTime();
  if (seitEndeMs < FRUEHESTENS_NACH_STUNDEN * MS_PER_HOUR) return false;
  return offeneAnrufe === 0 || seitEndeMs >= SPAETESTENS_NACH_STUNDEN * MS_PER_HOUR;
}
