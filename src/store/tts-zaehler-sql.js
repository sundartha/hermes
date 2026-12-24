const FEHLER = "[pg] tts-zaehler fehlgeschlagen:";
const BUCHEN_SQL = `INSERT INTO platform_tts_usage (id, kostenstelle_zeichen) VALUES (1, $1)
  ON CONFLICT (id) DO UPDATE SET kostenstelle_zeichen = platform_tts_usage.kostenstelle_zeichen + EXCLUDED.kostenstelle_zeichen`;

export function macheTtsZaehlerSql({ schreiber, protokoll = console }) {
  return {
    async buchen(zeichen) {
      try {
        await schreiber.withClient((client) => client.query(BUCHEN_SQL, [zeichen]));
      } catch (fehler) {
        protokoll.error(FEHLER, fehler.message);
        throw fehler;
      }
    },
  };
}
