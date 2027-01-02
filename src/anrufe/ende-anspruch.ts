import type { AnrufBeendetZustand, GespeicherterAnruf } from "../begriffe/eingang.ts";
import { jetztDatum } from "../utils/eingang.ts";
import type { BeendetesErgebnis, HangUp } from "./call-termination.ts";

export interface Anspruchsspeicher {
  beendeAnrufEinmal: (callId: string, ende: { status: AnrufBeendetZustand; grund: string | null; endedAt?: string; abgehobenUm?: string; auflegenAusser?: readonly string[] }) => Promise<GespeicherterAnruf | null>;
}

export interface Endefehler {
  callId: string;
  endstatus: AnrufBeendetZustand;
  grund: string | null;
  zeitpunkt: string;
  auflegenAusser?: readonly string[];
}

export type MeldeErledigt = (erledigt: boolean) => void;

interface Auftrag {
  store: Anspruchsspeicher;
  callId: string;
  endstatus: AnrufBeendetZustand;
  grund: string | null;
  auflegen: HangUp;
  auflegenAusser?: readonly string[] | undefined;
  abgehobenUm?: string | undefined;
  zeitpunkt?: (() => Promise<string | undefined>) | undefined;
  beiGewonnen?: () => void;
  beiEndefehler?: ((fehler: Endefehler) => void | Promise<void>) | undefined;
  meldeErledigt?: MeldeErledigt | undefined;
  auflegenAuchVerloren: boolean;
}

export function beanspruchtesEnde({ store, callId, endstatus, grund, auflegen, auflegenAusser, abgehobenUm, zeitpunkt: endeZeitpunkt, beiGewonnen, beiEndefehler, meldeErledigt, auflegenAuchVerloren }: Auftrag): { ende: () => Promise<GespeicherterAnruf | null>; auflegen: HangUp } {
  let verloren = false;
  const leitungen = auflegenAusser ? { auflegenAusser } : {};
  const ende = async () => {
    let zeitpunkt = jetztDatum().toISOString();
    const beanspruche = async () => {
      const endedAt = await endeZeitpunkt?.();
      if (endedAt !== undefined) zeitpunkt = endedAt;
      return store.beendeAnrufEinmal(callId, { status: endstatus, grund, ...(endedAt === undefined ? {} : { endedAt }), ...(abgehobenUm ? { abgehobenUm } : {}), ...leitungen });
    };
    const gewonnen = await beanspruche().catch(async (fehler: unknown) => {
      await beiEndefehler?.({ callId, endstatus, grund, zeitpunkt, ...leitungen });
      meldeErledigt?.(false);
      throw fehler;
    });
    meldeErledigt?.(true);
    verloren = !gewonnen;
    if (gewonnen) beiGewonnen?.();
    return gewonnen;
  };
  const legeAuf = auflegen ? async (beendet?: BeendetesErgebnis) => (verloren && !auflegenAuchVerloren ? undefined : auflegen(beendet)) : auflegen;
  return { ende, auflegen: legeAuf };
}
