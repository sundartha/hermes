import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import { macheAnrufSuche } from "./anruf-lesen.ts";
import { type Auftrag, type Geschrieben, macheAnrufSchreiben } from "./anruf-schreiben.ts";
import type { Laeufer, Schreibreihe, WacheRegister } from "./typen.ts";

interface Abhaengigkeiten {
  runner: Laeufer;
  schreibreihe: Schreibreihe;
  wache: WacheRegister;
}

interface Beendeauftrag extends Omit<Auftrag, "werte"> {
  werte: (call: GespeicherterAnruf, abgehoben: string | null) => unknown[];
}

type AnrufBeenden = (auftrag: Beendeauftrag) => Promise<Geschrieben>;

export function macheAnrufBeenden({ runner, schreibreihe, wache }: Abhaengigkeiten): AnrufBeenden {
  const { leseAnrufInReihe } = macheAnrufSuche({ runner, wache, schreibreihe });
  const schreibeAnruf = macheAnrufSchreiben({ runner, schreibreihe, lese: leseAnrufInReihe, zeileFehlt: wache.austragenWennBestaetigt });
  return async ({ werte, ...auftrag }) => {
    const abgehoben = wache.abgehobenVon(auftrag.callId);
    const ergebnis = await schreibeAnruf({ ...auftrag, werte: (call) => werte(call, abgehoben) });
    wache.beenden(auftrag.callId);
    if (abgehoben && ergebnis.call && !ergebnis.call.answeredAt) ergebnis.call.answeredAt = abgehoben;
    return ergebnis;
  };
}
