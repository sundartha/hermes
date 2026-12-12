import type { AnrufZustand } from "../begriffe/anruf-zustand.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import type { HangUp } from "./call-termination.ts";

export interface Anspruchsspeicher {
  beendeAnrufEinmal: (callId: string, status: AnrufZustand, grund: string | null) => Promise<boolean>;
}

export interface Endefehler {
  callId: string;
  endstatus: AnrufZustand;
  grund: string | null;
  zeitpunkt: string;
}

interface Auftrag {
  store: Anspruchsspeicher;
  callId: string;
  endstatus: AnrufZustand;
  grund: string | null;
  auflegen: HangUp;
  beiGewonnen?: () => void;
  beiEndefehler?: ((fehler: Endefehler) => void) | undefined;
  nurEinmal: boolean;
}

export function beanspruchtesEnde({ store, callId, endstatus, grund, auflegen, beiGewonnen, beiEndefehler, nurEinmal }: Auftrag): { ende: () => Promise<void>; auflegen: HangUp } {
  let verloren = false;
  const ende = async () => {
    const zeitpunkt = jetztDatum().toISOString();
    const gewonnen = await store.beendeAnrufEinmal(callId, endstatus, grund).catch((fehler: unknown) => {
      beiEndefehler?.({ callId, endstatus, grund, zeitpunkt });
      throw fehler;
    });
    verloren = nurEinmal && !gewonnen;
    if (!verloren) beiGewonnen?.();
  };
  const legeAuf = auflegen ? async () => (verloren ? undefined : auflegen()) : auflegen;
  return { ende, auflegen: legeAuf };
}
