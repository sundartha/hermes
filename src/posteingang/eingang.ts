import { anrufdaten } from "../anrufdaten/eingang.ts";
import { leseVerbindung, schreibVerbindung } from "../store/eingang.js";
import { type Abhaengigkeiten, machePosteingangAbruf, type PosteingangAbruf } from "./abruf-sql.ts";

export { qualifiesAsInboxEntry } from "./inbox-entry.ts";

interface Posteingangsdaten {
  takeInboxEntries: PosteingangAbruf["abrufen"];
}

export function machePosteingangsdaten(abhaengigkeiten: Abhaengigkeiten): Posteingangsdaten {
  return { takeInboxEntries: machePosteingangAbruf(abhaengigkeiten).abrufen };
}

export const posteingangsdaten = machePosteingangsdaten({
  lesend: leseVerbindung,
  schreibend: schreibVerbindung,
  posteingangGesehen: anrufdaten.posteingangGesehen,
});
