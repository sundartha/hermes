import { AsyncLocalStorage } from "node:async_hooks";
import type { OffenerSchritt } from "./arbeitsschritt-regeln.ts";

const ZUGANG = Symbol("Zugang zum Arbeitsschritt");
const OHNE_HILFE = "Im offenen Arbeitsschritt sind Abfragen nur ueber imMandantenArbeit oder inTransaktion erlaubt";
const BEENDET = "Der Arbeitsschritt dieser Verbindung ist schon beendet";

export interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: unknown[]; command?: string }>;
  [ZUGANG]?: Zugang;
}

export type Verwerfen = (fehler: unknown) => void;

interface Schritt extends OffenerSchritt {
  verbindung: Verbindung;
  verwerfen: Verwerfen;
  beendet: boolean;
  gescheitert: { fehler: unknown } | null;
  scheitern: (fehler: unknown) => void;
}

interface Zugang {
  schritt: Schritt | null;
  angeschlossen: number;
  oeffnen: <Ergebnis>(arbeit: () => Promise<Ergebnis>) => Promise<Ergebnis>;
}

interface Laeufer {
  withClient: <Ergebnis>(arbeit: (client: Verbindung, verwerfen: Verwerfen) => Promise<Ergebnis>) => Promise<Ergebnis>;
}

function neuerSchritt(verbindung: Verbindung, verwerfen: Verwerfen): Schritt {
  const schritt: Schritt = {
    kunde: null,
    verbindung,
    verwerfen,
    beendet: false,
    gescheitert: null,
    scheitern(fehler) {
      schritt.gescheitert ??= { fehler };
    },
  };
  return schritt;
}

export function offenerSchritt(client: Verbindung): OffenerSchritt | null {
  const schritt = client[ZUGANG]?.schritt ?? null;
  if (schritt?.beendet) throw new Error(BEENDET);
  return schritt;
}

export function alsSchritt<Ergebnis>(client: Verbindung, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
  const zugang = client[ZUGANG];
  return zugang ? zugang.oeffnen(arbeit) : arbeit();
}

export async function angeschlossen<Ergebnis>(client: Verbindung, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
  const zugang = client[ZUGANG];
  const schritt = zugang?.schritt;
  if (!zugang || !schritt) return arbeit();
  zugang.angeschlossen += 1;
  try {
    return await arbeit();
  } catch (fehler) {
    schritt.scheitern(fehler);
    throw fehler;
  } finally {
    zugang.angeschlossen -= 1;
  }
}

function sichtImSchritt(schritt: Schritt): Verbindung {
  const zugang: Zugang = { schritt, angeschlossen: 0, oeffnen: (arbeit) => arbeit() };
  return {
    query: async (sql, werte) => {
      if (schritt.beendet) throw new Error(BEENDET);
      if (zugang.angeschlossen === 0) {
        const fehler = new Error(OHNE_HILFE);
        schritt.scheitern(fehler);
        throw fehler;
      }
      return schritt.verbindung.query(sql, werte);
    },
    [ZUGANG]: zugang,
  };
}

export function mitSchritten(runner: Laeufer): Laeufer {
  const laufend = new AsyncLocalStorage<Schritt>();

  function sichtMitEigenemSchritt(verbindung: Verbindung, verwerfen: Verwerfen): Verbindung {
    const zugang: Zugang = {
      schritt: null,
      angeschlossen: 0,
      async oeffnen(arbeit) {
        const schritt = neuerSchritt(verbindung, verwerfen);
        zugang.schritt = schritt;
        try {
          const ergebnis = await laufend.run(schritt, arbeit);
          if (schritt.gescheitert) throw schritt.gescheitert.fehler;
          return ergebnis;
        } catch (fehler) {
          throw schritt.gescheitert ? schritt.gescheitert.fehler : fehler;
        } finally {
          schritt.beendet = true;
          zugang.schritt = null;
        }
      },
    };
    return { ...verbindung, [ZUGANG]: zugang };
  }

  return {
    async withClient(arbeit) {
      const schritt = laufend.getStore();
      if (schritt && !schritt.beendet) return arbeit(sichtImSchritt(schritt), schritt.verwerfen);
      return runner.withClient((verbindung, verwerfen) => arbeit(sichtMitEigenemSchritt(verbindung, verwerfen), verwerfen));
    },
  };
}
