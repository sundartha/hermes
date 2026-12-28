import { AsyncLocalStorage } from "node:async_hooks";
import { fehlerText, schlafe } from "../utils/eingang.ts";

const UNBEKANNT = Symbol("noch nicht abgefragt");
const WEG = Symbol("Anruf nicht mehr vorhanden");

type Stand = string | typeof UNBEKANNT | typeof WEG;

interface Stoerungsmelder {
  gescheitert: (fehler: unknown) => void;
  gelungen: () => void;
}

interface Eintrag {
  wartende: number;
  stand: Stand;
  lesestoerung: Stoerungsmelder;
}

function meldetJeStoerungEinmal(was: string): Stoerungsmelder {
  let gestoert = false;
  return {
    gescheitert: (fehler) => {
      if (!gestoert) console.error(`[consult] ${was} gescheitert, jeder Takt versucht es erneut:`, fehlerText(fehler));
      gestoert = true;
    },
    gelungen: () => {
      gestoert = false;
    },
  };
}

interface Quelle {
  liesStaende: (callIds: string[]) => Promise<{ id: string; stand: string }[]>;
  tickMs: number;
}

interface Anmeldung<Inhalt> {
  liesBeiAenderung(): Promise<Inhalt | null>;
  liesFrisch(): Promise<Inhalt | null>;
  abmelden(): void;
}

export interface AnrufAenderungen {
  anmelden<Inhalt>(callId: string, lesen: () => Promise<Inhalt>): Anmeldung<Inhalt>;
}

export function makeAnrufAenderungen({ liesStaende, tickMs }: Quelle): AnrufAenderungen {
  const angemeldet = new Map<string, Eintrag>();
  const ausserhalbDerAnfrage = AsyncLocalStorage.snapshot();
  const abfragestoerung = meldetJeStoerungEinmal("gemeinsame Abfrage");
  let laeuft = false;

  async function runde(): Promise<void> {
    const gefragt = [...angemeldet];
    try {
      const zeilen = await liesStaende(gefragt.map(([callId]) => callId));
      const staende = new Map(zeilen.map(({ id, stand }) => [id, stand]));
      for (const [callId, eintrag] of gefragt) eintrag.stand = staende.get(callId) ?? WEG;
      abfragestoerung.gelungen();
    } catch (fehler) {
      abfragestoerung.gescheitert(fehler);
    }
  }

  async function frageSolangeJemandWartet(): Promise<void> {
    if (laeuft) return;
    laeuft = true;
    while (angemeldet.size > 0) {
      await runde();
      await schlafe(tickMs);
    }
    laeuft = false;
  }

  function anmelden<Inhalt>(callId: string, lesen: () => Promise<Inhalt>): Anmeldung<Inhalt> {
    const eintrag = angemeldet.get(callId) ?? {
      wartende: 0,
      stand: UNBEKANNT,
      lesestoerung: meldetJeStoerungEinmal(`Lesen von Anruf ${callId}`),
    };
    eintrag.wartende += 1;
    angemeldet.set(callId, eintrag);
    ausserhalbDerAnfrage(frageSolangeJemandWartet).catch(abfragestoerung.gescheitert);
    let gelesen: { stand: Stand; inhalt: Inhalt } | null = null;
    async function liesFrisch(): Promise<Inhalt | null> {
      const { stand } = eintrag;
      try {
        gelesen = { stand, inhalt: await lesen() };
        eintrag.lesestoerung.gelungen();
      } catch (fehler) {
        eintrag.lesestoerung.gescheitert(fehler);
      }
      return gelesen?.inhalt ?? null;
    }
    return {
      liesFrisch,
      liesBeiAenderung: async () => (gelesen?.stand === eintrag.stand ? gelesen.inhalt : liesFrisch()),
      abmelden() {
        eintrag.wartende -= 1;
        if (eintrag.wartende === 0) angemeldet.delete(callId);
      },
    };
  }

  return { anmelden };
}
