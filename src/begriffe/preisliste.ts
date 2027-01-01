import { E164 } from "./rufnummern.ts";

export interface Preiszeile {
  land: string;
  zielvorwahl: string;
  herkunft: string[];
  mikroUsd: number;
  genau: boolean;
}

export interface BeschriebenePreiszeile extends Preiszeile {
  beschreibung: string | null;
}

interface Herkunft {
  ziffern: string;
  land: string | undefined;
}

export const HERKUNFT_LOCAL = "local";

const PLATZHALTER_ZIFFER = "X";

export function istKurzwahl({ zielvorwahl }: Preiszeile): boolean {
  return zielvorwahl.includes(PLATZHALTER_ZIFFER);
}

const RANG_LOCAL = Number.MAX_SAFE_INTEGER;
const RANG_ALLE = 0;

export function vorwahlenVon(nummer: string): string[] {
  const ziffern = nummer.replace("+", "");
  return Array.from(ziffern, (_ziffer, stelle) => ziffern.slice(0, stelle + 1));
}

function landVon(ziffern: string, zeilen: readonly Preiszeile[]): string | undefined {
  const passende = zeilen.filter((zeile) => !zeile.genau && ziffern.startsWith(zeile.zielvorwahl));
  passende.sort((eine, andere) => andere.zielvorwahl.length - eine.zielvorwahl.length);
  return passende[0]?.land;
}

function herkunftRang(zeile: Preiszeile, { ziffern, land }: Herkunft): number | null {
  if (zeile.herkunft.length === 0) return RANG_ALLE;
  if (zeile.herkunft[0] === HERKUNFT_LOCAL) return zeile.land === land ? RANG_LOCAL : null;
  const passende = zeile.herkunft.filter((vorwahl) => ziffern.startsWith(vorwahl));
  return passende.length > 0 ? Math.max(...passende.map((vorwahl) => vorwahl.length)) : null;
}

function giltFuerZiel({ genau, zielvorwahl }: Preiszeile, ziffern: string): boolean {
  return genau ? ziffern === zielvorwahl : ziffern.startsWith(zielvorwahl);
}

export function preisAusVorwahlen(eigene: Herkunft, zeilenDesZiels: readonly Preiszeile[]): number | null {
  const bewerber = zeilenDesZiels.flatMap((zeile) => {
    const rang = herkunftRang(zeile, eigene);
    return rang === null ? [] : [{ laenge: zeile.zielvorwahl.length, rang, mikroUsd: zeile.mikroUsd }];
  });
  bewerber.sort((eine, andere) => andere.laenge - eine.laenge || andere.rang - eine.rang || andere.mikroUsd - eine.mikroUsd);
  return bewerber[0]?.mikroUsd ?? null;
}

export function waehlePreis({ von, nach, zeilen }: { von: string; nach: string; zeilen: readonly Preiszeile[] }): number | null {
  if (!E164.test(von) || !E164.test(nach)) return null;
  const ziffern = von.slice(1);
  const ziel = nach.slice(1);
  return preisAusVorwahlen(
    { ziffern, land: landVon(ziffern, zeilen) },
    zeilen.filter((zeile) => giltFuerZiel(zeile, ziel)),
  );
}
