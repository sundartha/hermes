import type { schreibVerbindung } from "../../store/eingang.js";
import { fehlerText } from "../../utils/eingang.ts";

interface Zeichenzaehler {
  buchen: (zeichen: number) => Promise<void>;
}

const FEHLER = "[pg] tts-zaehler fehlgeschlagen:";
const BUCHEN_SQL = `INSERT INTO platform_tts_usage (id, kostenstelle_zeichen) VALUES (1, $1)
  ON CONFLICT (id) DO UPDATE SET kostenstelle_zeichen = platform_tts_usage.kostenstelle_zeichen + EXCLUDED.kostenstelle_zeichen`;

export function macheZeichenzaehler({ schreibend }: { schreibend: typeof schreibVerbindung }): Zeichenzaehler {
  return {
    async buchen(zeichen) {
      try {
        await schreibend.withClient((client) => client.query(BUCHEN_SQL, [zeichen]));
      } catch (fehler) {
        console.error(FEHLER, fehlerText(fehler));
        throw fehler;
      }
    },
  };
}
