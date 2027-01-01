import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import type { Laeufer } from "../kundendaten/eingang.ts";
import { leseVerbindung } from "../store/eingang.js";
import type { OffenerAnruf } from "./sprachminute-nachbuchen.ts";
import { offeneSprachminuten } from "./ueber-alle-kunden.ts";

interface Abrechnungsdaten {
  offeneSprachminuten: (seitIso: string) => Promise<OffenerAnruf<GespeicherterAnruf>[]>;
}

export function macheAbrechnungsdaten({ runner }: { runner: Laeufer }): Abrechnungsdaten {
  return {
    offeneSprachminuten: (seitIso) => offeneSprachminuten(runner, seitIso),
  };
}

export const abrechnungsdaten = macheAbrechnungsdaten({ runner: leseVerbindung });
