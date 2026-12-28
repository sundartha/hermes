import { AsyncLocalStorage } from "node:async_hooks";
import { makeChainMutex } from "../utils/eingang.ts";
import type { Fristen, OffenerSchritt } from "./arbeitsschritt-regeln.ts";

const ZUGANG = Symbol("Zugang zum Arbeitsschritt");
const OHNE_HILFE = "Im offenen Arbeitsschritt sind Abfragen nur ueber imMandantenArbeit oder inTransaktion erlaubt";
const BEENDET = "Der Arbeitsschritt dieser Verbindung ist schon beendet";

type Arbeit<Ergebnis> = () => Promise<Ergebnis>;

interface Antwort {
  rows: unknown[];
  command?: string;
}

export interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<Antwort>;
  [ZUGANG]?: Zugang;
}

export type Verwerfen = (fehler: unknown) => void;

interface Schritt extends OffenerSchritt {
  verbindung: Verbindung;
  verwerfen: Verwerfen;
  gescheitert: { fehler: unknown } | null;
}

interface Ebene {
  schritt: Schritt;
  darueber: Ebene | null;
  beendet: boolean;
  einreihen: <Ergebnis>(arbeit: Arbeit<Ergebnis>) => Promise<Ergebnis>;
  beenden: () => Promise<void>;
}

interface Zugang {
  ebene: Ebene | null;
  oeffnen: <Ergebnis>(fristen: Fristen | null, arbeit: Arbeit<Ergebnis>) => Promise<Ergebnis>;
  anschliessen: <Ergebnis>(arbeit: Arbeit<Ergebnis>) => Promise<Ergebnis>;
}

interface Laeufer {
  withClient: <Ergebnis>(arbeit: (client: Verbindung, verwerfen: Verwerfen) => Promise<Ergebnis>) => Promise<Ergebnis>;
}

function neueEbene(schritt: Schritt, darueber: Ebene | null): Ebene {
  const hintereinander = makeChainMutex();
  let unfertig = 0;
  const ebene: Ebene = {
    schritt,
    darueber,
    beendet: false,
    async einreihen(arbeit) {
      unfertig += 1;
      try {
        return await hintereinander(() => {
          if (schritt.gescheitert) throw schritt.gescheitert.fehler;
          return arbeit();
        });
      } finally {
        unfertig -= 1;
      }
    },
    async beenden() {
      while (unfertig > 0) await hintereinander(() => undefined);
      ebene.beendet = true;
    },
  };
  return ebene;
}

function naechsteOffene(ebene: Ebene | null | undefined): Ebene | null {
  let offen = ebene ?? null;
  while (offen?.beendet) offen = offen.darueber;
  return offen;
}

function offenOderFehler(ebene: Ebene): Ebene {
  const offen = naechsteOffene(ebene);
  if (!offen) throw new Error(BEENDET);
  return offen;
}

export function offenerSchritt(client: Verbindung): OffenerSchritt | null {
  const ebene = client[ZUGANG]?.ebene;
  return ebene ? offenOderFehler(ebene).schritt : null;
}

export function alsSchritt<Ergebnis>(client: Verbindung, fristen: Fristen | null, arbeit: Arbeit<Ergebnis>): Promise<Ergebnis> {
  const zugang = client[ZUGANG];
  return zugang ? zugang.oeffnen(fristen, arbeit) : arbeit();
}

export function angeschlossen<Ergebnis>(client: Verbindung, arbeit: Arbeit<Ergebnis>): Promise<Ergebnis> {
  const zugang = client[ZUGANG];
  return zugang?.ebene ? zugang.anschliessen(arbeit) : arbeit();
}

export function mitSchritten(runner: Laeufer): Laeufer {
  const laufend = new AsyncLocalStorage<Ebene>();

  function aktuelleEbene(ebene: Ebene): Ebene {
    const aufrufer = naechsteOffene(laufend.getStore());
    return aufrufer?.schritt === ebene.schritt ? aufrufer : offenOderFehler(ebene);
  }

  async function ausfuehren<Ergebnis>(ebene: Ebene, arbeit: Arbeit<Ergebnis>): Promise<Ergebnis> {
    const { schritt } = ebene;
    const lauf = laufend.run(ebene, async () => arbeit());
    await lauf.catch((fehler: unknown) => {
      schritt.gescheitert ??= { fehler };
    });
    await ebene.beenden();
    if (schritt.gescheitert) throw schritt.gescheitert.fehler;
    return lauf;
  }

  async function anschliessen<Ergebnis>(ebene: Ebene, arbeit: Arbeit<Ergebnis>): Promise<Ergebnis> {
    const darueber = aktuelleEbene(ebene);
    return darueber.einreihen(() => ausfuehren(neueEbene(darueber.schritt, darueber), arbeit));
  }

  async function abfragen(ebene: Ebene, sql: string, werte?: unknown[]): Promise<Antwort> {
    return aktuelleEbene(ebene).einreihen(() => ebene.schritt.verbindung.query(sql, werte));
  }

  function sichtImSchritt(ebene: Ebene): Verbindung {
    const { schritt } = ebene;
    let angeschlosseneAufrufe = 0;
    return {
      async query(sql, werte) {
        offenOderFehler(ebene);
        if (angeschlosseneAufrufe === 0) {
          const fehler = new Error(OHNE_HILFE);
          schritt.gescheitert ??= { fehler };
          throw fehler;
        }
        return abfragen(ebene, sql, werte);
      },
      [ZUGANG]: {
        ebene,
        oeffnen: (_fristen, arbeit) => arbeit(),
        anschliessen: (arbeit) =>
          anschliessen(ebene, async () => {
            angeschlosseneAufrufe += 1;
            try {
              return await arbeit();
            } finally {
              angeschlosseneAufrufe -= 1;
            }
          }),
      },
    };
  }

  function sichtMitEigenemSchritt(verbindung: Verbindung, verwerfen: Verwerfen): Verbindung {
    const zugang: Zugang = {
      ebene: null,
      async oeffnen(fristen, arbeit) {
        const ebene = neueEbene({ kunde: null, bekannteFristen: fristen, verbindung, verwerfen, gescheitert: null }, null);
        zugang.ebene = ebene;
        try {
          return await ausfuehren(ebene, arbeit);
        } finally {
          zugang.ebene = null;
        }
      },
      anschliessen: (arbeit) => (zugang.ebene ? anschliessen(zugang.ebene, arbeit) : arbeit()),
    };
    return {
      ...verbindung,
      query: (sql, werte) => (zugang.ebene ? abfragen(zugang.ebene, sql, werte) : verbindung.query(sql, werte)),
      [ZUGANG]: zugang,
    };
  }

  return {
    async withClient(arbeit) {
      const ebene = naechsteOffene(laufend.getStore());
      if (ebene) return arbeit(sichtImSchritt(ebene), ebene.schritt.verwerfen);
      return runner.withClient((verbindung, verwerfen) => arbeit(sichtMitEigenemSchritt(verbindung, verwerfen), verwerfen));
    },
  };
}
