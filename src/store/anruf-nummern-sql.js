import { fehlerText } from "../utils/eingang.ts";

const FEHLER = "[pg] anruf-nummern lesen fehlgeschlagen:";

export function macheAnrufNummernSql({ anrufFinden }) {
  return {
    async aktivBelegt(e164) {
      if (!e164) return false;
      try {
        return await anrufFinden.nummerImAnruf(e164);
      } catch (err) {
        console.error(FEHLER, fehlerText(err));
        throw err;
      }
    },
  };
}
