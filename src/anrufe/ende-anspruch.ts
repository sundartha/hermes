import type { AnrufZustand, BeendeterAnruf } from "../begriffe/anruf-zustand.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import type { BeendetesErgebnis, HangUp } from "./call-termination.ts";

export interface Anspruchsspeicher {
  beendeAnrufEinmal: ((callId: string, status: AnrufZustand, grund: string | null) => Promise<BeendeterAnruf | null>) &
    ((callId: string, ende: { status: AnrufZustand; grund: string | null; endedAt: string }) => Promise<BeendeterAnruf | null>);
}

export interface Endefehler {
  callId: string;
  endstatus: AnrufZustand;
  grund: string | null;
  zeitpunkt: string;
}

export type MeldeErledigt = (erledigt: boolean) => void;

interface Auftrag {
  store: Anspruchsspeicher;
  callId: string;
  endstatus: AnrufZustand;
  grund: string | null;
  auflegen: HangUp;
  zeitpunkt?: (() => Promise<string | undefined>) | undefined;
  beiGewonnen?: () => void;
  beiEndefehler?: ((fehler: Endefehler) => void | Promise<void>) | undefined;
  meldeErledigt?: MeldeErledigt | undefined;
  nurEinmal: boolean;
}

export function beanspruchtesEnde({ store, callId, endstatus, grund, auflegen, zeitpunkt: endeZeitpunkt, beiGewonnen, beiEndefehler, meldeErledigt, nurEinmal }: Auftrag): { ende: () => Promise<BeendeterAnruf | null>; auflegen: HangUp } {
  let verloren = false;
  const ende = async () => {
    let zeitpunkt = jetztDatum().toISOString();
    const beanspruche = async () => {
      const endedAt = await endeZeitpunkt?.();
      if (endedAt !== undefined) zeitpunkt = endedAt;
      return endedAt === undefined ? store.beendeAnrufEinmal(callId, endstatus, grund) : store.beendeAnrufEinmal(callId, { status: endstatus, grund, endedAt });
    };
    const gewonnen = await beanspruche().catch(async (fehler: unknown) => {
      await beiEndefehler?.({ callId, endstatus, grund, zeitpunkt });
      meldeErledigt?.(false);
      throw fehler;
    });
    meldeErledigt?.(true);
    verloren = nurEinmal && !gewonnen;
    if (!verloren) beiGewonnen?.();
    return gewonnen;
  };
  const legeAuf = auflegen ? async (beendet?: BeendetesErgebnis) => (verloren ? undefined : auflegen(beendet)) : auflegen;
  return { ende, auflegen: legeAuf };
}
