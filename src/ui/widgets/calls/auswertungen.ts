import { feld } from "../gemeinsam/ist-objekt.ts";
import { isAwaitPlaceholder, Nachfrage } from "../gemeinsam/nachfrage.ts";
import { TOOL_GET_CALL_RESULT, Werkzeuge, type WerkzeugFenster } from "../gemeinsam/werkzeuge.ts";

interface Ziel {
  ergebnis(id: string, daten: unknown): void;
  gestoppt(id: string): void;
}

export class Auswertungen {
  private readonly werkzeuge: Werkzeuge;
  private readonly ziel: Ziel;
  private nachfragen: Nachfrage[] = [];

  constructor(fenster: WerkzeugFenster, ziel: Ziel) {
    this.werkzeuge = new Werkzeuge(fenster);
    this.ziel = ziel;
  }

  verfolge(anrufe: readonly unknown[]): void {
    for (const nachfrage of this.nachfragen) nachfrage.beende();
    this.werkzeuge.vergissOffene();
    this.nachfragen = anrufe.filter(isAwaitPlaceholder).flatMap((anruf) => {
      const id = feld(anruf, "id");
      return typeof id === "string" ? [this.frageNach(id)] : [];
    });
  }

  empfange(nachricht: unknown): void {
    this.werkzeuge.empfange(nachricht);
  }

  private frageNach(id: string): Nachfrage {
    const nachfrage = new Nachfrage(() => {
      this.werkzeuge.rufeZuAnruf(TOOL_GET_CALL_RESULT, id, ({ daten, fehler }) => {
        if (fehler) {
          if (nachfrage.endgueltigGescheitert()) this.ziel.gestoppt(id);
          else nachfrage.plane();
          return;
        }
        nachfrage.gelungen();
        if (isAwaitPlaceholder(daten)) nachfrage.plane();
        else this.ziel.ergebnis(id, daten);
      });
    });
    nachfrage.plane();
    return nachfrage;
  }
}
