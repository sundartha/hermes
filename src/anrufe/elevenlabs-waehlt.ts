import { ANRUF_AKTIV, busyAware, callFailureReason, endeZwischenBeginnUndJetzt } from "../begriffe/eingang.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";
import { beendeAnruf, endeUmAus } from "./anruf-abschluss.ts";
import type { Abschlusswege, Endespeicher } from "./anruf-abschluss.ts";

export interface Leitungsmeldung {
  ereignis?: string | null;
  callControlId?: string | null;
  verbindung?: string;
  von?: string;
  an?: string;
  gemeldetUm?: string | undefined;
  hangupCause?: string;
  sipHangupCause?: string;
}

interface Anruf {
  id: string;
  status?: string | undefined;
  startedAt?: string | undefined;
  answeredAt?: string | undefined;
  maxDurationS?: number;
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

export async function beendeNachAuflegen<Fertig, Speicher extends Endespeicher>(
  call: Omit<Anruf, "status">,
  meldung: Leitungsmeldung,
  wege: Abschlusswege<Fertig, Speicher>,
): Promise<void> {
  const { callControlId: leitung, gemeldetUm, hangupCause, sipHangupCause } = meldung;
  const ausgang = call.answeredAt
    ? { endstatus: "completed" as const, fehlergrund: null }
    : { endstatus: "failed" as const, fehlergrund: busyAware(callFailureReason({ status: "failed", diagnostics: { hangupCause, sipHangupCause } })) };
  await beendeAnruf({ id: call.id }, { ende: { ...ausgang, zeitpunkt: endeUmAus(call, gemeldetUm), auflegenAusser: leitung ? [leitung] : [] } }, wege);
}

export async function verarbeiteLeitungsmeldung<Fertig, Speicher extends Leitungsspeicher & Endespeicher>(
  wege: Abschlusswege<Fertig, Speicher>,
  meldung: Leitungsmeldung,
): Promise<string | null> {
  const { store } = wege;
  const { ereignis, callControlId: leitung, von, an, gemeldetUm } = meldung;
  if (!ereignis || !leitung) return null;
  const callId = await store.anrufstartMarker.ordneLeitungZu({ leitung, von, an });
  if (!callId) return null;
  const call = await store.leseCall?.(callId);
  if (call?.status !== ANRUF_AKTIV) return callId;
  if (ereignis === CALL_CONTROL_EREIGNIS.ABGEHOBEN) await store.markAnswered(callId, abgehobenUm(call, gemeldetUm));
  if (ereignis === CALL_CONTROL_EREIGNIS.AUFGELEGT) await beendeNachAuflegen(call, meldung, wege);
  return callId;
}
