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
}

export function macheAnrufAnlegen<Client, Zeile extends Anruf>({ einreihen, schreiben }: Abhaengigkeiten<Client, Zeile>): AnrufAnlegen<Zeile> {
  const offen = new Map<string, Promise<unknown>>();
  const aenderungen = new Map<string, Promise<void>>();
  return {
    beginne(anruf) {
      offen.set(anruf.id, einreihen((client) => schreiben(client, anruf)));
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
