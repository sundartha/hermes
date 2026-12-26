import { schlafe } from "../utils/zeitquelle.ts";
import { PruefFehler } from "./kunde-sql.ts";

export interface Runner<Argumente extends unknown[]> {
  withClient: <T>(arbeit: (...argumente: Argumente) => Promise<T>) => Promise<T>;
}

export interface Schreibvorgaenge {
  merke: <T>(vorgang: Promise<T>, callId?: string) => Promise<T>;
  meldeVerlust: (fehler: unknown) => void;
  laeufer: <Argumente extends unknown[]>(runner: Runner<Argumente>) => Runner<Argumente>;
  momentaufnahme: (betrifft?: (callId: string | undefined) => boolean) => Promise<void>;
  abwarten: (bis?: Promise<unknown>) => Promise<void>;
}

export function macheSchreibvorgaenge(): Schreibvorgaenge {
  const laufende = new Map<Promise<unknown>, string | undefined>();
  const beobachter = new Set<(fehler: unknown) => void>();

  function meldeVerlust(fehler: unknown): void {
    if (fehler instanceof PruefFehler) return;
    for (const melden of beobachter) melden(fehler);
  }

  function merke<T>(vorgang: Promise<T>, callId?: string): Promise<T> {
    laufende.set(vorgang, callId);
    vorgang.then(
      () => laufende.delete(vorgang),
      (fehler: unknown) => {
        laufende.delete(vorgang);
        meldeVerlust(fehler);
      },
    );
    return vorgang;
  }

  return {
    merke,
    meldeVerlust,
    laeufer: (runner) => ({ withClient: (arbeit) => merke(runner.withClient(arbeit)) }),
    async momentaufnahme(betrifft = () => true) {
      await Promise.allSettled([...laufende].filter(([, callId]) => betrifft(callId)).map(([vorgang]) => vorgang));
    },
    async abwarten(bis) {
      const gescheitert: unknown[] = [];
      const melden = (fehler: unknown): void => {
        gescheitert.push(fehler);
      };
      beobachter.add(melden);
      try {
        await bis;
        do {
          await Promise.allSettled([...laufende.keys()]);
          await schlafe(0);
        } while (laufende.size > 0);
      } finally {
        beobachter.delete(melden);
      }
      if (gescheitert.length > 0) throw gescheitert[0];
    },
  };
}
