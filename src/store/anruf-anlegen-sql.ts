import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import { makeKeyedChainMutex, messeSpeichern } from "../utils/eingang.ts";
import type { Schreibvorgaenge } from "./schreibvorgaenge.ts";

const FEHLER = "[pg] Schreiben zu einem Anruf fehlgeschlagen";

type Anruf = Pick<GespeicherterAnruf, "id">;

interface Abhaengigkeiten<Zeile extends Anruf> {
  merke: Schreibvorgaenge["merke"];
  schreiben: (anruf: Zeile) => Promise<unknown>;
}

export interface AnrufAnlegen<Zeile extends Anruf> {
  schreibeJeAnruf: <T>(callId: string, arbeit: () => Promise<T>) => Promise<T>;
  beginne: (anruf: Zeile) => void;
  bestaetige: (callId: string) => Promise<void>;
  abwarten: (callId: string) => Promise<void>;
  merke: (callId: string, aenderung: Promise<unknown>) => void;
}

export function macheAnrufAnlegen<Zeile extends Anruf>({ merke, schreiben }: Abhaengigkeiten<Zeile>): AnrufAnlegen<Zeile> {
  const nacheinander = makeKeyedChainMutex();
  const laufendesAnlegen = new Map<string, Promise<unknown>>();
  const offen = new Map<string, Promise<unknown>>();
  const aenderungen = new Map<string, Promise<void>>();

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
    beginne(anruf) {
      const lauf = schreibeJeAnruf(anruf.id, () => schreiben(anruf));
      offen.set(anruf.id, lauf);
      laufendesAnlegen.set(anruf.id, lauf);
      const vorbei = (): void => {
        laufendesAnlegen.delete(anruf.id);
      };
      lauf.then(vorbei, vorbei);
    },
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
