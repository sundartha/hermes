import type { AnrufZustand } from "../begriffe/anruf-zustand.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import type { EndeSchritt, HangUp } from "./call-termination.ts";

export interface Anspruchsspeicher {
  beendeAnrufEinmal: ((callId: string, status: AnrufZustand, grund: string | null) => Promise<boolean>) &
    ((callId: string, ende: { status: AnrufZustand; grund: string | null; endedAt: string }) => Promise<boolean>);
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
  zeitpunkt?: (() => Promise<string | undefined>) | undefined;
  beiGewonnen?: () => void;
  beiEndefehler?: ((fehler: Endefehler) => void) | undefined;
  nurEinmal: boolean;
}

export function beanspruchtesEnde({ store, callId, endstatus, grund, auflegen, zeitpunkt: endeZeitpunkt, beiGewonnen, beiEndefehler, nurEinmal }: Auftrag): { ende: () => Promise<void>; auflegen: HangUp } {
  let verloren = false;
  const ende = async () => {
    const zeitpunkt = jetztDatum().toISOString();
    const beanspruche = async () => {
      const endedAt = await endeZeitpunkt?.();
      return endedAt === undefined ? store.beendeAnrufEinmal(callId, endstatus, grund) : store.beendeAnrufEinmal(callId, { status: endstatus, grund, endedAt });
    };
    const gewonnen = await beanspruche().catch((fehler: unknown) => {
      beiEndefehler?.({ callId, endstatus, grund, zeitpunkt });
      throw fehler;
    });
    verloren = nurEinmal && !gewonnen;
    if (!verloren) beiGewonnen?.();
  };
  const legeAuf = auflegen ? async () => (verloren ? undefined : auflegen()) : auflegen;
  return { ende, auflegen: legeAuf };
}

export function endeMitAnspruchWennMoeglich(
  auftrag: Omit<Auftrag, "store"> & { store: Partial<Anspruchsspeicher>; schreibeEnde: EndeSchritt },
): { ende: EndeSchritt; auflegen: HangUp } {
  const { store, schreibeEnde, ...rest } = auftrag;
  if (!store.beendeAnrufEinmal) return { ende: schreibeEnde, auflegen: rest.auflegen };
  return beanspruchtesEnde({ ...rest, store: { beendeAnrufEinmal: store.beendeAnrufEinmal.bind(store) } });
}
