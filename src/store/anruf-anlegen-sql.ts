interface Anruf {
  id: string;
}

interface Abhaengigkeiten<Client, Zeile extends Anruf> {
  einreihen: (arbeit: (client: Client) => Promise<unknown>) => Promise<unknown>;
  schreiben: (client: Client, anruf: Zeile) => Promise<unknown>;
}

export interface AnrufAnlegen<Zeile extends Anruf> {
  beginne: (anruf: Zeile) => void;
  bestaetige: (callId: string) => Promise<void>;
  abwarten: (callId: string) => Promise<void>;
  merke: (callId: string, aenderung: Promise<unknown>) => void;
  schreibend: <T>(schreiben: Promise<T>) => Promise<T>;
  schreibendeAbwarten: () => Promise<void>;
}

export function macheAnrufAnlegen<Client, Zeile extends Anruf>({ einreihen, schreiben }: Abhaengigkeiten<Client, Zeile>): AnrufAnlegen<Zeile> {
  const offen = new Map<string, Promise<unknown>>();
  const aenderungen = new Map<string, Promise<void>>();
  const schreibende = new Set<Promise<unknown>>();
  return {
    beginne(anruf) {
      offen.set(anruf.id, einreihen((client) => schreiben(client, anruf)));
    },
    async bestaetige(callId) {
      const offenes = offen.get(callId);
      offen.delete(callId);
      await offenes;
    },
    async abwarten(callId) {
      await Promise.allSettled([offen.get(callId), aenderungen.get(callId)]);
    },
    schreibend(schreiben) {
      const ende = schreiben.then(
        () => undefined,
        () => undefined,
      );
      schreibende.add(ende);
      ende.then(
        () => schreibende.delete(ende),
        () => undefined,
      );
      return schreiben;
    },
    async schreibendeAbwarten() {
      await Promise.allSettled([...schreibende]);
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
