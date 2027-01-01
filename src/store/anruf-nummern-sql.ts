import { fehlerText } from "../utils/eingang.ts";
import type { AnrufFinden } from "./anruf-finden.ts";

const FEHLER = "[pg] anruf-nummern lesen fehlgeschlagen:";

interface AnrufNummern {
  aktivBelegt: (e164: string | null | undefined) => Promise<boolean>;
}

export function macheAnrufNummernSql({ anrufFinden }: { anrufFinden: Pick<AnrufFinden, "nummerImAnruf"> }): AnrufNummern {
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
