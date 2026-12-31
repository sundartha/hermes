import { entferneKlammern } from "../i18n/eingang.ts";

export const AGENT_ROLE = "agent";
const CALLER_ROLE = "caller";

interface GespeicherteZeile {
  role: string;
  text: string;
}

interface AnbieterZeile {
  role?: string | null;
  message?: string | null;
}

export const roleOf = (role: string | null | undefined): string => (role === AGENT_ROLE ? AGENT_ROLE : CALLER_ROLE);

export function bereitsGespeicherteAnbieterZeilen(
  gespeichert: readonly GespeicherteZeile[],
  zeilen: readonly (AnbieterZeile | null | undefined)[],
): number {
  const gleich = (eintrag: GespeicherteZeile, zeile: AnbieterZeile | null | undefined) =>
    eintrag.role === roleOf(zeile?.role) && eintrag.text === entferneKlammern(zeile?.message);
  const hoechstens = Math.min(gespeichert.length, zeilen.length);
  const laengen = Array.from(Array(hoechstens).keys(), (index) => hoechstens - index);
  const treffer = laengen.find((anzahl) =>
    gespeichert.slice(gespeichert.length - anzahl).every((eintrag, index) => gleich(eintrag, zeilen[index])),
  );
  return treffer ?? 0;
}
