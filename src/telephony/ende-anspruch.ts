import type { AnrufZustand } from "../begriffe/anruf-zustand.ts";
import { vermerkeFehlergrund } from "./call-termination.ts";
import type { HangUp } from "./call-termination.ts";

export interface Anspruchsspeicher {
  beendeAnrufEinmal: (callId: string, status: AnrufZustand) => Promise<boolean>;
  recordFailureReason: (callId: string, grund: string | null) => unknown;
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
    const vermerkt = vermerkeFehlergrund({ store, callId, reason: grund });
    const gewonnen = await store.beendeAnrufEinmal(callId, endstatus);
    verloren = nurEinmal && !gewonnen;
    if (!verloren) beiGewonnen?.();
    await vermerkt;
  };
  const legeAuf = auflegen ? async () => (verloren ? undefined : auflegen()) : auflegen;
  return { ende, auflegen: legeAuf };
}
