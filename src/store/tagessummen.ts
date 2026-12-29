import { CANCELED, FAILURE_REASON_BASE_TOKENS, failureReasonBase, type AnrufZustand } from "../begriffe/eingang.ts";

const ANGENOMMEN = "angenommen";
const LAUFEND = "laufend";
const SONSTIGE = "sonstige";
const ABGEBROCHEN: AnrufZustand = "cancelled";
const RICHTUNGEN = ["inbound", "outbound"];
const ERGEBNISSE = [ANGENOMMEN, LAUFEND, ...FAILURE_REASON_BASE_TOKENS, SONSTIGE];

interface Ausgang {
  abgehoben: boolean;
  beendet: boolean;
  status: AnrufZustand;
  grund: string | null;
}

export interface AnrufeZeile extends Ausgang {
  richtung: string;
  anzahl: number;
}

interface AnrufeDesTages {
  richtung: string;
  ergebnis: string;
  anzahl: number;
}

export interface Tagessummen {
  anrufe: AnrufeDesTages[];
}

export function tagesergebnis({ abgehoben, beendet, status, grund }: Ausgang): string {
  if (abgehoben) return beendet ? ANGENOMMEN : LAUFEND;
  const basis = failureReasonBase(grund) ?? (status === ABGEBROCHEN ? CANCELED : null);
  if (basis === null) return beendet ? SONSTIGE : LAUFEND;
  return FAILURE_REASON_BASE_TOKENS.includes(basis) ? basis : SONSTIGE;
}

export function tagesmesswerte(zeilen: AnrufeZeile[]): Tagessummen {
  const anzahlFuer = (richtung: string, ergebnis: string) =>
    zeilen
      .filter((zeile) => zeile.richtung === richtung && tagesergebnis(zeile) === ergebnis)
      .reduce((summe, { anzahl }) => summe + anzahl, 0);
  return {
    anrufe: RICHTUNGEN.flatMap((richtung) =>
      ERGEBNISSE.map((ergebnis) => ({ richtung, ergebnis, anzahl: anzahlFuer(richtung, ergebnis) })),
    ),
  };
}
