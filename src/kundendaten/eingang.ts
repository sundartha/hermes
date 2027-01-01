import { anrufeDesKundenLoeschen, leseVerbindung, nachLaufendenSchreibern, schreibVerbindung } from "../store/eingang.js";
import { macheHandyVerbinden } from "./handy-verbinden.ts";
import { macheKontoLoeschen, type LoeschAbhaengigkeiten } from "./konto-loeschen.ts";

type Kundendaten = ReturnType<typeof macheHandyVerbinden> & ReturnType<typeof macheKontoLoeschen>;

interface Speicherzugang extends Omit<LoeschAbhaengigkeiten, "privateNummerLoeschen"> {
  schreibend: typeof schreibVerbindung;
}

export function macheKundendaten({ lesend, schreibend, nachLaufendenSchreibern, anrufeDesKundenLoeschen }: Speicherzugang): Kundendaten {
  const handy = macheHandyVerbinden(schreibend);
  const { privateNummerLoeschen } = handy;
  const loeschen = macheKontoLoeschen({ lesend, nachLaufendenSchreibern, anrufeDesKundenLoeschen, privateNummerLoeschen });
  return {
    handyFensterOeffnen: handy.handyFensterOeffnen,
    handyAnruferMerken: handy.handyAnruferMerken,
    handyBestaetigen: handy.handyBestaetigen,
    privateNummerLoeschen,
    eraseTenantData: loeschen.eraseTenantData,
    kontoLoeschKandidaten: loeschen.kontoLoeschKandidaten,
    kontoLoeschStand: loeschen.kontoLoeschStand,
    kontoLoeschen: loeschen.kontoLoeschen,
  };
}

export const kundendaten = macheKundendaten({ lesend: leseVerbindung, schreibend: schreibVerbindung, nachLaufendenSchreibern, anrufeDesKundenLoeschen });
