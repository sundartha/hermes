import type { AnrufZustand } from "../begriffe/anruf-zustand.ts";
import type { HangUp } from "./call-termination.ts";

export interface Anspruchsspeicher {
  beendeAnrufEinmal: (callId: string, status: AnrufZustand, grund: string | null) => Promise<boolean>;
}

interface Auftrag {
  store: Anspruchsspeicher;
  callId: string;
  endstatus: AnrufZustand;
  grund: string | null;
  auflegen: HangUp;
  beiGewonnen?: () => void;
  nurEinmal: boolean;
}

export function beanspruchtesEnde({ store, callId, endstatus, grund, auflegen, beiGewonnen, nurEinmal }: Auftrag): { ende: () => Promise<void>; auflegen: HangUp } {
  let verloren = false;
  const ende = async () => {
    const gewonnen = await store.beendeAnrufEinmal(callId, endstatus, grund);
    verloren = nurEinmal && !gewonnen;
    if (!verloren) beiGewonnen?.();
  };
  const legeAuf = auflegen ? async () => (verloren ? undefined : auflegen()) : auflegen;
  return { ende, auflegen: legeAuf };
}
