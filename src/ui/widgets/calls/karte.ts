import { mount } from "../gemeinsam/fluegel-animation.ts";
import { setzeRuhendenFluegel } from "../gemeinsam/fluegel-ruhend.ts";
import { uebersetzungStarten } from "../gemeinsam/uebersetzung.ts";
import { anruflisteStarten, type ListenFenster } from "./anrufliste.ts";

type KartenFenster = Parameters<typeof uebersetzungStarten>[0] & ListenFenster & Parameters<typeof setzeRuhendenFluegel>[0];

export function karteStarten(fenster: KartenFenster): void {
  uebersetzungStarten(fenster);
  fenster.HermesWingCanvas = { mount };
  anruflisteStarten(fenster);
  setzeRuhendenFluegel(fenster, fenster.document);
}
