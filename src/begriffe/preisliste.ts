export interface Preiszeile {
  land: string;
  zielvorwahl: string;
  herkunft: string[];
  mikroUsd: number;
  genau: boolean;
}

export const HERKUNFT_LOCAL = "local";

export const PLATZHALTER_ZIFFER = "X";
