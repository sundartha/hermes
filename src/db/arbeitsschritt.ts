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
  rowCount?: number | null;
}

export interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<Antwort>;
  [ZUGANG]?: Zugang;
}

export interface Skriptverbindung extends Verbindung {
  exec: (sql: string) => Promise<unknown>;
}

export type Verwerfen = (fehler: unknown) => void;

interface Schritt<Art extends Verbindung> extends OffenerSchritt {
  verbindung: Art;
  verwerfen: Verwerfen;
  gescheitert: { fehler: unknown } | null;
}

interface Ebene<Art extends Verbindung> {
  schritt: Schritt<Art>;
  darueber: Ebene<Art> | null;
  beendet: boolean;
  einreihen: <Ergebnis>(arbeit: Arbeit<Ergebnis>) => Promise<Ergebnis>;
  beenden: () => Promise<void>;
}

export interface Offen {
  schritt: OffenerSchritt;
  anschliessen: <Ergebnis>(arbeit: Arbeit<Ergebnis>) => Promise<Ergebnis>;
}

interface Zugang {
  readonly offen: Offen | null;
  verwerfen: Verwerfen;
  oeffnen?: <Ergebnis>(fristen: Fristen | null, arbeit: Arbeit<Ergebnis>) => Promise<Ergebnis>;
}

interface Laeufer<Art extends Verbindung> {
  withClient: <Ergebnis>(arbeit: (client: Art, verwerfen: Verwerfen) => Promise<Ergebnis>) => Promise<Ergebnis>;
}

function neueEbene<Art extends Verbindung>(schritt: Schritt<Art>, darueber: Ebene<Art> | null): Ebene<Art> {
  const hintereinander = makeChainMutex();
  let unfertig = 0;
  const ebene: Ebene<Art> = {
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

function naechsteOffene<Art extends Verbindung>(ebene: Ebene<Art> | null | undefined): Ebene<Art> | null {
  let offen = ebene ?? null;
  while (offen?.beendet) offen = offen.darueber;
  return offen;
}

export function offenerSchritt(client: Verbindung): Offen | null {
  return client[ZUGANG]?.offen ?? null;
}

export function alsSchritt<Ergebnis>(client: Verbindung, fristen: Fristen | null, arbeit: Arbeit<Ergebnis>): Promise<Ergebnis> {
  const oeffnen = client[ZUGANG]?.oeffnen;
  return oeffnen ? oeffnen(fristen, arbeit) : arbeit();
}

export function verbindungVerwerfen(client: Verbindung, fehler: unknown): void {
  client[ZUGANG]?.verwerfen(fehler);
}

export function mitSchritten<Art extends Verbindung>(runner: Laeufer<Art>): Laeufer<Art> {
  const laufend = new AsyncLocalStorage<Ebene<Art>>();

  function aktuelleEbene(ebene: Ebene<Art>): Ebene<Art> {
    const aufrufer = naechsteOffene(laufend.getStore());
    const offen = aufrufer?.schritt === ebene.schritt ? aufrufer : naechsteOffene(ebene);
    if (!offen) throw new Error(BEENDET);
    return offen;
  }

  async function ausfuehren<Ergebnis>(ebene: Ebene<Art>, arbeit: Arbeit<Ergebnis>): Promise<Ergebnis> {
    const { schritt } = ebene;
    const lauf = laufend.run(ebene, async () => arbeit());
    await lauf.catch((fehler: unknown) => {
      schritt.gescheitert ??= { fehler };
    });
    await ebene.beenden();
    if (schritt.gescheitert) throw schritt.gescheitert.fehler;
    return lauf;
  }

  async function anschliessen<Ergebnis>(ebene: Ebene<Art>, arbeit: Arbeit<Ergebnis>): Promise<Ergebnis> {
    const darueber = aktuelleEbene(ebene);
    return darueber.einreihen(() => ausfuehren(neueEbene(darueber.schritt, darueber), arbeit));
  }

  async function abfragen(ebene: Ebene<Art>, sql: string, werte?: unknown[]): Promise<Antwort> {
    return aktuelleEbene(ebene).einreihen(() => ebene.schritt.verbindung.query(sql, werte));
  }

  function sichtImSchritt(ebene: Ebene<Art>): Art {
    const { schritt } = ebene;
    let angeschlosseneAufrufe = 0;
    return {
      ...schritt.verbindung,
      async query(sql: string, werte?: unknown[]) {
        if (angeschlosseneAufrufe === 0) {
          const fehler = new Error(OHNE_HILFE);
          schritt.gescheitert ??= { fehler };
          throw fehler;
        }
        return abfragen(ebene, sql, werte);
      },
      [ZUGANG]: {
        verwerfen: schritt.verwerfen,
        offen: {
          schritt,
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
      },
    };
  }

  function sichtMitEigenemSchritt(verbindung: Art, verwerfen: Verwerfen): Art {
    let eigene: Ebene<Art> | null = null;
    return {
      ...verbindung,
      query: (sql: string, werte?: unknown[]) => (eigene ? abfragen(eigene, sql, werte) : verbindung.query(sql, werte)),
      [ZUGANG]: {
        verwerfen,
        get offen(): Offen | null {
          const ebene = eigene;
          return ebene && { schritt: ebene.schritt, anschliessen: (arbeit) => anschliessen(ebene, arbeit) };
        },
        async oeffnen(fristen, arbeit) {
          const ebene = neueEbene({ kunde: null, bekannteFristen: fristen, verbindung, verwerfen, gescheitert: null }, null);
          eigene = ebene;
          try {
            return await ausfuehren(ebene, arbeit);
          } finally {
            eigene = null;
          }
        },
      },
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
