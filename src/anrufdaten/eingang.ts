import { leseVerbindung, schreibVerbindung } from "../store/eingang.js";
import { macheRueckfrage, type RueckfrageAblage, type Verbindungen } from "./rueckfrage.ts";

export function macheAnrufdaten({ lesend, schreibend }: Verbindungen): RueckfrageAblage {
  const rueckfrage = macheRueckfrage({ lesend, schreibend });
  return {
    rueckfrageGelesen: rueckfrage.rueckfrageGelesen,
    zustellungSchreiben: rueckfrage.zustellungSchreiben,
  };
}

export const anrufdaten = macheAnrufdaten({ lesend: leseVerbindung, schreibend: schreibVerbindung });
