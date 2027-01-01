import { schreibVerbindung } from "../store/eingang.js";
import { macheHandyVerbinden } from "./handy-verbinden.ts";

type Kundendaten = ReturnType<typeof macheHandyVerbinden>;

export function macheKundendaten({ schreibend }: { schreibend: typeof schreibVerbindung }): Kundendaten {
  const handy = macheHandyVerbinden(schreibend);
  return {
    handyFensterOeffnen: handy.handyFensterOeffnen,
    handyAnruferMerken: handy.handyAnruferMerken,
    handyBestaetigen: handy.handyBestaetigen,
  };
}

export const kundendaten = macheKundendaten({ schreibend: schreibVerbindung });
