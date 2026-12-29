import { ANRUF_AKTIV, endeZwischenBeginnUndJetzt } from "../begriffe/eingang.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";

export interface Leitungsmeldung {
  ereignis?: string | null;
  callControlId?: string | null;
  verbindung?: string;
  von?: string;
  an?: string;
  gemeldetUm?: string;
}

interface Anruf {
  id: string;
  status?: string | undefined;
  startedAt?: string | undefined;
}

export interface Leitungsspeicher {
  anrufstartMarker: {
    ordneLeitungZu: (meldung: { leitung: string; von?: string | undefined; an?: string | undefined }) => Promise<string | null>;
  };
  leseCall?: (callId: string) => Promise<Anruf | null | undefined>;
  markAnswered: (callId: string, abgehobenUm?: string) => unknown;
}

export const kommtVonEigenerVerbindung = ({ verbindung }: Leitungsmeldung, eigene: string | undefined): boolean =>
  Boolean(eigene) && verbindung === eigene;

const abgehobenUm = ({ startedAt }: Anruf, gemeldetUm: string | undefined): string | undefined =>
  startedAt && gemeldetUm ? endeZwischenBeginnUndJetzt(startedAt, gemeldetUm) : gemeldetUm;

export async function verarbeiteLeitungsmeldung(store: Leitungsspeicher, meldung: Leitungsmeldung): Promise<string | null> {
  const { ereignis, callControlId: leitung, von, an, gemeldetUm } = meldung;
  if (!ereignis || !leitung) return null;
  const callId = await store.anrufstartMarker.ordneLeitungZu({ leitung, von, an });
  if (!callId || ereignis !== CALL_CONTROL_EREIGNIS.ABGEHOBEN) return callId;
  const call = await store.leseCall?.(callId);
  if (call?.status === ANRUF_AKTIV) await store.markAnswered(callId, abgehobenUm(call, gemeldetUm));
  return callId;
}
