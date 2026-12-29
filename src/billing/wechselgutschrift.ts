import { z } from "zod";

const RECHNUNGSZEILE = z.object({
  amount: z.number().int(),
  discount_amounts: z.array(z.object({ amount: z.number().int() })).nullish(),
  period: z.object({ start: z.number() }),
  parent: z.object({ subscription_item_details: z.object({ proration: z.boolean() }).nullish() }).nullish(),
});
const RECHNUNGEN = z.array(z.object({ lines: z.object({ data: z.array(RECHNUNGSZEILE) }) }));

interface Zeitraum {
  beginn: number;
  ende: number;
}

interface Restwert {
  gezahltCents: number;
  zeitraum: Zeitraum;
  zeitpunkt: number;
  restminuten: number;
  kontingent: number | undefined;
}

const anteil = (rest: number, ganzes: number): number => (ganzes > 0 ? Math.min(1, Math.max(0, rest / ganzes)) : 0);

export function gutschriftCents({ gezahltCents, zeitraum: { beginn, ende }, zeitpunkt, restminuten, kontingent = 0 }: Restwert): number {
  const uebrig = Math.min(anteil(ende - zeitpunkt, ende - beginn), anteil(restminuten, kontingent));
  return Math.round(gezahltCents * uebrig);
}

export function gezahlterPreisAus(bezahlteRechnungen: unknown, periodenBeginn: number): number | null {
  const zeilen = RECHNUNGEN.parse(bezahlteRechnungen).flatMap(({ lines }) => lines.data);
  const monatspreis = zeilen.find(
    ({ parent, period }) => parent?.subscription_item_details?.proration === false && period.start === periodenBeginn,
  );
  if (!monatspreis) return null;
  const rabatte = monatspreis.discount_amounts ?? [];
  return rabatte.reduce((rest, { amount }) => rest - amount, monatspreis.amount);
}
