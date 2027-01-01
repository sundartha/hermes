import { makeKeyedChainMutex, messeSpeichern } from "../utils/eingang.ts";
import type { Schreibvorgaenge } from "./schreibvorgaenge.ts";

const FEHLER = "[pg] Schreiben zu einem Anruf fehlgeschlagen";

export interface Schreibreihe {
  schreibeJeAnruf: <T>(callId: string, arbeit: () => Promise<T>) => Promise<T>;
  beginne: (callId: string, arbeit: () => Promise<unknown>) => void;
  anlegenGescheitert: (callId: string) => boolean;
  bestaetige: (callId: string) => Promise<void>;
  abwarten: (callId: string) => Promise<void>;
  merke: (callId: string, aenderung: Promise<unknown>) => void;
}

export function macheSchreibreihe({ merke }: Pick<Schreibvorgaenge, "merke">): Schreibreihe {
  const nacheinander = makeKeyedChainMutex();
  const laufendesAnlegen = new Map<string, Promise<unknown>>();
  const offen = new Map<string, Promise<unknown>>();
  const aenderungen = new Map<string, Promise<void>>();
  const gescheitert = new Set<string>();

  function schreibeJeAnruf<T>(callId: string, arbeit: () => Promise<T>): Promise<T> {
    const anlegen = laufendesAnlegen.get(callId);
    const lauf = nacheinander(callId, async () => {
      await anlegen;
      return messeSpeichern(arbeit).catch((fehler: unknown) => {
        console.error(FEHLER);
        throw fehler;
      });
    });
    return merke(lauf, callId);
  }

  return {
    schreibeJeAnruf,
    beginne(callId, arbeit) {
      const lauf = schreibeJeAnruf(callId, () =>
        arbeit().catch((fehler: unknown) => {
          gescheitert.add(callId);
          throw fehler;
        }),
      );
      offen.set(callId, lauf);
      laufendesAnlegen.set(callId, lauf);
      const vorbei = (): void => {
        laufendesAnlegen.delete(callId);
      };
      lauf.then(vorbei, vorbei);
    },
    anlegenGescheitert: (callId) => gescheitert.has(callId),
    async bestaetige(callId) {
      try {
        await offen.get(callId);
      } finally {
        offen.delete(callId);
      }
    },
    async abwarten(callId) {
      await Promise.allSettled([offen.get(callId), aenderungen.get(callId)]);
    },
    merke(callId, aenderung) {
      const ende = aenderung.then(
        () => undefined,
        () => undefined,
      );
      aenderungen.set(callId, ende);
      ende.then(
        () => {
          if (aenderungen.get(callId) === ende) aenderungen.delete(callId);
        },
        () => undefined,
      );
    },
  };
}
