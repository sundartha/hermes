import { anrufdaten } from "../anrufdaten/eingang.ts";
import { leseVerbindung, schreibVerbindung } from "../store/eingang.js";
import { type Abhaengigkeiten as Abrufabhaengigkeiten, machePosteingangAbruf, type PosteingangAbruf } from "./abruf-sql.ts";
import { type Abhaengigkeiten as Aufgabenabhaengigkeiten, type Aufgabenablage, macheAufgabenSql } from "./aufgaben-sql.ts";

export { actionItemKey } from "./aufgaben-sql.ts";
export { qualifiesAsInboxEntry } from "./inbox-entry.ts";

type Abhaengigkeiten = Aufgabenabhaengigkeiten & Pick<Abrufabhaengigkeiten, "posteingangGesehen">;

interface Posteingangsdaten extends Omit<Aufgabenablage, "aufgabenLesen"> {
  takeInboxEntries: PosteingangAbruf["abrufen"];
}

export function machePosteingangsdaten({ lesend, schreibend, posteingangGesehen, zusammenfassungSchreiben }: Abhaengigkeiten): Posteingangsdaten {
  const aufgaben = macheAufgabenSql({ lesend, schreibend, zusammenfassungSchreiben });
  return {
    takeInboxEntries: machePosteingangAbruf({ lesend, aufgabenLesen: aufgaben.aufgabenLesen, posteingangGesehen }).abrufen,
    addActionItem: aufgaben.addActionItem,
    toggleActionItem: aufgaben.toggleActionItem,
    addNotification: aufgaben.addNotification,
    zusammenfassungAbschliessen: aufgaben.zusammenfassungAbschliessen,
  };
}

export const posteingangsdaten = machePosteingangsdaten({
  lesend: leseVerbindung,
  schreibend: schreibVerbindung,
  posteingangGesehen: anrufdaten.posteingangGesehen,
  zusammenfassungSchreiben: anrufdaten.zusammenfassungSchreiben,
});
