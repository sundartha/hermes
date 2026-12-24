import { schlafe } from "../utils/zeitquelle.ts";

const istFalscheEingabe = (fehler: unknown): boolean => fehler instanceof Error && "pruefung" in fehler && fehler.pruefung === true;

export interface Runner<Argumente extends unknown[]> {
  withClient: <T>(arbeit: (...argumente: Argumente) => Promise<T>) => Promise<T>;
}

export interface Schreibvorgaenge {
  merke: <T>(vorgang: Promise<T>) => Promise<T>;
  laeufer: <Argumente extends unknown[]>(runner: Runner<Argumente>) => Runner<Argumente>;
  momentaufnahme: () => Promise<void>;
  abwarten: (bis?: Promise<unknown>) => Promise<void>;
}

export function macheSchreibvorgaenge(): Schreibvorgaenge {
  const laufende = new Set<Promise<unknown>>();
  const beobachter = new Set<(fehler: unknown) => void>();

  function merke<T>(vorgang: Promise<T>): Promise<T> {
    laufende.add(vorgang);
    vorgang.then(
      () => laufende.delete(vorgang),
      (fehler: unknown) => {
        laufende.delete(vorgang);
        if (istFalscheEingabe(fehler)) return;
        for (const melden of beobachter) melden(fehler);
      },
    );
    return vorgang;
  }

  return {
    merke,
    laeufer: (runner) => ({ withClient: (arbeit) => merke(runner.withClient(arbeit)) }),
    async momentaufnahme() {
      await Promise.allSettled([...laufende]);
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
          await Promise.allSettled([...laufende]);
          await schlafe(0);
        } while (laufende.size > 0);
      } finally {
        beobachter.delete(melden);
      }
      if (gescheitert.length > 0) throw gescheitert[0];
    },
  };
}
