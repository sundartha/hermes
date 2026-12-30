import { CANCELED, CATALOG_SLUGS, FAILURE_REASON_BASE_TOKENS, MIKRO_USD_JE_USD, failureReasonBase, type AnrufZustand } from "../begriffe/eingang.ts";

const ANGENOMMEN = "angenommen";
const LAUFEND = "laufend";
export const SONSTIGE = "sonstige";
export const ABGEBROCHEN: AnrufZustand = "cancelled";
const RICHTUNGEN = ["inbound", "outbound"];
const ERGEBNISSE = [ANGENOMMEN, LAUFEND, ...FAILURE_REASON_BASE_TOKENS, SONSTIGE];

interface Ausgang {
  abgehoben: boolean;
  beendet: boolean;
  status: AnrufZustand;
  grund: string | null;
}

interface AnrufeZeile extends Ausgang {
  richtung: string;
  anzahl: number;
  gespraechSekunden: number;
  rueckfragen: number;
  kostenMikroUsd: number;
}

interface AbosJeTarif {
  tarif: string | null;
  anzahl: number;
}

export interface Tageszeile {
  anrufe: AnrufeZeile[];
  anmeldungen: number;
  abos: AbosJeTarif[];
}

interface AnrufeDesTages {
  richtung: string;
  ergebnis: string;
  anzahl: number;
}

interface RichtungDesTages {
  richtung: string;
  gespraechSekunden: number;
  kostenUsd: number;
}

export interface Tagessummen {
  anrufe: AnrufeDesTages[];
  richtungen: RichtungDesTages[];
  rueckfragen: number;
  anmeldungen: number;
  abos: { tarif: string; anzahl: number }[];
}

export function tagesergebnis({ abgehoben, beendet, status, grund }: Ausgang): string {
  if (abgehoben) return beendet ? ANGENOMMEN : LAUFEND;
  const basis = failureReasonBase(grund) ?? (status === ABGEBROCHEN ? CANCELED : null);
  if (basis === null) return beendet ? SONSTIGE : LAUFEND;
  return FAILURE_REASON_BASE_TOKENS.includes(basis) ? basis : SONSTIGE;
}

type Summenfeld = "anzahl" | "gespraechSekunden" | "rueckfragen" | "kostenMikroUsd";

const summe = (zeilen: AnrufeZeile[], feld: Summenfeld): number => zeilen.reduce((bisher, zeile) => bisher + zeile[feld], 0);

export function tagesmesswerte({ anrufe: zeilen, anmeldungen, abos }: Tageszeile): Tagessummen {
  const inRichtung = (richtung: string) => zeilen.filter((zeile) => zeile.richtung === richtung);
  const anzahlFuer = (richtung: string, ergebnis: string) =>
    summe(inRichtung(richtung).filter((zeile) => tagesergebnis(zeile) === ergebnis), "anzahl");
  return {
    anrufe: RICHTUNGEN.flatMap((richtung) =>
      ERGEBNISSE.map((ergebnis) => ({ richtung, ergebnis, anzahl: anzahlFuer(richtung, ergebnis) })),
    ),
    richtungen: RICHTUNGEN.map((richtung) => ({
      richtung,
      gespraechSekunden: summe(inRichtung(richtung), "gespraechSekunden"),
      kostenUsd: summe(inRichtung(richtung), "kostenMikroUsd") / MIKRO_USD_JE_USD,
    })),
    rueckfragen: summe(zeilen, "rueckfragen"),
    anmeldungen,
    abos: CATALOG_SLUGS.map((tarif) => ({ tarif, anzahl: abos.find((abo) => abo.tarif === tarif)?.anzahl ?? 0 })),
  };
}
