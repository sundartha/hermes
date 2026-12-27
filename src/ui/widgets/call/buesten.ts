import type { Anzeige } from "./anzeige.ts";
import { BUESTEN_BILDER } from "./buesten-bilder.ts";
import { parseTimestampMs } from "./laufzeit.ts";

type Bueste = keyof typeof BUESTEN_BILDER;

const OHNE_NUMMER: Bueste = "marcus";
const REIHENFOLGE: readonly Bueste[] = [OHNE_NUMMER, "cleopatra", "napoleon", "socrates"];
const BUESTE = "[data-bueste]";

export function buesteFuer(nummer: string | null): Bueste {
  const ziffern = nummer?.match(/\d/g) ?? [];
  const summe = ziffern.reduce((bisher, ziffer) => bisher + Number(ziffer), 0);
  return REIHENFOLGE[summe % REIHENFOLGE.length] ?? OHNE_NUMMER;
}

export function verbunden(status: unknown, answeredAt: unknown): boolean {
  return status === "in_progress" || status === "completed" || parseTimestampMs(answeredAt) !== null;
}

export function zeigeBueste(anzeige: Anzeige, nummer: string | null): void {
  const bild = anzeige.element(BUESTE);
  if (bild) bild.src = BUESTEN_BILDER[buesteFuer(nummer)];
}

export function zeigeVerbunden(anzeige: Anzeige, istVerbunden: boolean): void {
  anzeige.element(BUESTE)?.toggleAttribute?.("data-verbunden", istVerbunden);
}
