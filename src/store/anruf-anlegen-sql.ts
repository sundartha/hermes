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
}

export function macheAnrufAnlegen<Client, Zeile extends Anruf>({ einreihen, schreiben }: Abhaengigkeiten<Client, Zeile>): AnrufAnlegen<Zeile> {
  const offen = new Map<string, Promise<unknown>>();
  return {
    beginne(anruf) {
      offen.set(anruf.id, einreihen((client) => schreiben(client, anruf)));
    },
    async bestaetige(callId) {
      const offenes = offen.get(callId);
      offen.delete(callId);
      await offenes;
    },
  };
}
