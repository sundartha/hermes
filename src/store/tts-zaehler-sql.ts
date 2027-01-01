import type { Verbindung } from "../db/arbeitsschritt.ts";
import { fehlerText } from "../utils/eingang.ts";
import type { Runner } from "./schreibvorgaenge.ts";

const FEHLER = "[pg] tts-zaehler fehlgeschlagen:";
const BUCHEN_SQL = `INSERT INTO platform_tts_usage (id, kostenstelle_zeichen) VALUES (1, $1)
  ON CONFLICT (id) DO UPDATE SET kostenstelle_zeichen = platform_tts_usage.kostenstelle_zeichen + EXCLUDED.kostenstelle_zeichen`;

interface TtsZaehler {
  buchen: (zeichen: number) => Promise<void>;
}

export function macheTtsZaehlerSql({ schreiber }: { schreiber: Runner<[client: Verbindung]> }): TtsZaehler {
  return {
    async buchen(zeichen) {
      try {
        await schreiber.withClient((client) => client.query(BUCHEN_SQL, [zeichen]));
      } catch (fehler) {
        console.error(FEHLER, fehlerText(fehler));
        throw fehler;
      }
    },
  };
}
