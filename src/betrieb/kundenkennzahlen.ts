import { MS_PER_DAY, MS_PER_HOUR, monthStart, monthsForward } from "../utils/eingang.ts";

const TAGE_JE_WOCHE = 7;
const MS_JE_WOCHE = TAGE_JE_WOCHE * MS_PER_DAY;
export const ZAEHLBEGINN = new Date("2027-01-04T00:00:00.000Z");
const FRUEHESTENS_NACH_STUNDEN = 1;
const SPAETESTENS_NACH_STUNDEN = 47;
const MINDESTENS_KUNDEN = "10";
export const ANDERE = "andere";

export interface Zeitraum {
  beginn: Date;
  ende: Date;
}

export const utcTag = (zeitpunkt: Date): string => zeitpunkt.toISOString().slice(0, "JJJJ-MM-TT".length);

export interface Zeitraumlage {
  zaehlbeginn: Date;
  jetzt: Date;
  aufbewahrungTage: number;
  erledigt: string[];
}

export function offeneWochen({ zaehlbeginn, jetzt, aufbewahrungTage, erledigt }: Zeitraumlage): Zeitraum[] {
  const beendete = Math.max(0, Math.floor((jetzt.getTime() - zaehlbeginn.getTime()) / MS_JE_WOCHE));
  const anrufeAbMs = aufbewahrungTage > 0 ? jetzt.getTime() - aufbewahrungTage * MS_PER_DAY : -Infinity;
  return Array.from({ length: beendete }, (_leer, nummer) => {
    const beginnMs = zaehlbeginn.getTime() + nummer * MS_JE_WOCHE;
    return { beginn: new Date(beginnMs), ende: new Date(beginnMs + MS_JE_WOCHE) };
  }).filter(({ beginn }) => beginn.getTime() >= anrufeAbMs && !erledigt.includes(utcTag(beginn)));
}

export function offeneMonate({ zaehlbeginn, jetzt, erledigt }: Zeitraumlage): Zeitraum[] {
  const offene: Zeitraum[] = [];
  let beginn = monthsForward(monthStart(zaehlbeginn), 1);
  let ende = monthsForward(beginn, 1);
  while (ende <= jetzt) {
    if (!erledigt.includes(utcTag(beginn))) offene.push({ beginn, ende });
    beginn = ende;
    ende = monthsForward(beginn, 1);
  }
  return offene;
}

interface Reifelage {
  ende: Date;
  jetzt: Date;
  offeneAnrufe: number;
  fruehestensNachStunden?: number | undefined;
}

export function istReif({ ende, jetzt, offeneAnrufe, fruehestensNachStunden = FRUEHESTENS_NACH_STUNDEN }: Reifelage): boolean {
  const seitEndeMs = jetzt.getTime() - ende.getTime();
  if (seitEndeMs < fruehestensNachStunden * MS_PER_HOUR) return false;
  return offeneAnrufe === 0 || seitEndeMs >= SPAETESTENS_NACH_STUNDEN * MS_PER_HOUR;
}

export const geschuetzteGruppen = (faelleSql: string): string => `WITH faelle AS (${faelleSql}),
  grosse AS (
    SELECT merkmal, auspraegung FROM faelle GROUP BY merkmal, auspraegung HAVING count(DISTINCT kunde) >= ${MINDESTENS_KUNDEN}
  ), gruppiert AS (
    SELECT faelle.*, coalesce(grosse.auspraegung, '${ANDERE}') AS gruppe FROM faelle LEFT JOIN grosse USING (merkmal, auspraegung)
  )
  SELECT * FROM gruppiert WHERE (merkmal, gruppe) IN (
    SELECT merkmal, gruppe FROM gruppiert GROUP BY merkmal, gruppe HAVING count(DISTINCT kunde) >= ${MINDESTENS_KUNDEN}
  )`;
