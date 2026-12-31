import { MS_PER_DAY } from "../utils/eingang.ts";

const MINDESTALTER_MS = MS_PER_DAY;
export const HOECHSTENS_LOESCHEN_JE_LAUF = 3;

export interface TelnyxNummer {
  id: string;
  e164: string | null;
  connectionId: string | null;
  gekauftAm: string | null;
}

interface Loeschauswahl {
  loeschen: TelnyxNummer[];
  anzahl: number;
  hindernis: "nicht_freigegeben" | "zu_viele" | null;
}

export function zuLoeschendeNummern({
  nummernOhneKonto,
  eigeneVerbindung,
  jetztMs,
  freigegeben,
}: {
  nummernOhneKonto: TelnyxNummer[];
  eigeneVerbindung: string;
  jetztMs: number;
  freigegeben: boolean;
}): Loeschauswahl {
  const istAlt = (gekauftAm: string | null): boolean => jetztMs - Date.parse(gekauftAm ?? "") > MINDESTALTER_MS;
  const faellig = nummernOhneKonto.filter(
    ({ connectionId, gekauftAm }) => eigeneVerbindung !== "" && connectionId === eigeneVerbindung && istAlt(gekauftAm),
  );
  const anzahl = faellig.length;
  if (anzahl > 0 && !freigegeben) return { loeschen: [], anzahl, hindernis: "nicht_freigegeben" };
  if (anzahl > HOECHSTENS_LOESCHEN_JE_LAUF) return { loeschen: [], anzahl, hindernis: "zu_viele" };
  return { loeschen: faellig, anzahl, hindernis: null };
}
