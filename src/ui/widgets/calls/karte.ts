import { mount } from "../gemeinsam/fluegel-animation.ts";
import { setzeRuhendenFluegel } from "../gemeinsam/fluegel-ruhend.ts";
import { uebersetzungStarten } from "../gemeinsam/uebersetzung.ts";
import { anruflisteStarten, type ListenFenster } from "./anrufliste.ts";

type Ruhend = Parameters<typeof setzeRuhendenFluegel>[0];
type RuhendesDokument = Parameters<typeof setzeRuhendenFluegel>[1];
type UebersetzungsFenster = Parameters<typeof uebersetzungStarten>[0];
type KartenFenster = Ruhend &
  Omit<ListenFenster, "document"> &
  Omit<UebersetzungsFenster, "document"> & {
    document: RuhendesDokument & ListenFenster["document"] & UebersetzungsFenster["document"];
    HermesWingCanvas?: { mount?: typeof mount };
  };

export function karteStarten(fenster: KartenFenster): void {
  const seite = fenster;
  uebersetzungStarten(seite);
  seite.HermesWingCanvas = { mount };
  anruflisteStarten(seite);
  setzeRuhendenFluegel(seite, seite.document);
}
