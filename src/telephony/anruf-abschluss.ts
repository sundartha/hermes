import type { AnrufZustand } from "../begriffe/anruf-zustand.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { persistEndMitErgebnis, vermerkeFehlergrund } from "./call-termination.ts";
import type { AbrechnungsSchritt, EndeSchritt, HangUp, HangUpFehler } from "./call-termination.ts";

interface Anruf {
  id: string;
  status?: string;
}

interface Ende {
  endstatus: AnrufZustand;
  zeitpunkt?: string;
  grund?: string | null | undefined;
}

interface Endeoptionen {
  grund: string;
}

interface Endevermerk extends Ende {
  fehlergrund: string | null;
  nurWennNochAktiv?: boolean;
}

interface Abschlussgrund {
  ende: Endevermerk | EndeSchritt;
  auflegen: HangUp;
  beiAuflegefehler?: HangUpFehler;
}

export interface Endespeicher<Beendet = unknown> {
  endCallRecord: (callId: string, status: AnrufZustand, optionen?: Endeoptionen) => Beendet;
  setCallEndedAt: (callId: string, status: AnrufZustand, zeitpunkt: string) => Beendet;
  beendeAnrufMitGrund?: (callId: string, status: AnrufZustand, ende: { endedAt: string; grund: string }) => Beendet;
  recordFailureReason: (callId: string, grund: string | null) => unknown;
}

export interface Ergebnisspeicher {
  recordProviderCallResult: (callId: string, ergebnis: Anrufergebnis) => unknown;
}

interface Anrufergebnis {
  summary: string | null | undefined;
  objectiveAchieved: boolean | null | undefined;
}

interface Abschlussauftrag {
  persistEnd: EndeSchritt;
  hangUp: HangUp;
  bill: AbrechnungsSchritt;
  onHangUpError: HangUpFehler | undefined;
  callId: string;
}

export interface Abschlusswege<Fertig, Speicher> {
  store: Speicher;
  finishCall: Fertig;
  terminateAndBillCall: (auftrag: Abschlussauftrag) => Promise<void>;
  billThunk: (finishCall: Fertig, store: Speicher, callId: string) => AbrechnungsSchritt;
}

export function endeSchreiben<Beendet>(callId: string, { endstatus, zeitpunkt, grund }: Ende, store: Endespeicher<Beendet>): Beendet {
  if (zeitpunkt === undefined) return grund ? store.endCallRecord(callId, endstatus, { grund }) : store.endCallRecord(callId, endstatus);
  if (grund && store.beendeAnrufMitGrund) return store.beendeAnrufMitGrund(callId, endstatus, { endedAt: zeitpunkt, grund });
  return store.setCallEndedAt(callId, endstatus, zeitpunkt);
}

export function ergebnisSchreiben(callId: string, ergebnis: Anrufergebnis, store: Ergebnisspeicher): unknown {
  return store.recordProviderCallResult(callId, ergebnis);
}

function vermerkSchritt(call: Anruf, vermerk: Endevermerk, store: Endespeicher): EndeSchritt {
  const endCall = async () => {
    if (!vermerk.nurWennNochAktiv || call.status === ANRUF_AKTIV) return await endeSchreiben(call.id, { ...vermerk, grund: vermerk.fehlergrund }, store);
    return undefined;
  };
  return persistEndMitErgebnis({ store, callId: call.id, reason: vermerk.fehlergrund, endCall });
}

export async function beendeAnruf<Fertig, Speicher extends Endespeicher>(
  call: Anruf,
  { ende, auflegen, beiAuflegefehler }: Abschlussgrund,
  { store, finishCall, terminateAndBillCall, billThunk }: Abschlusswege<Fertig, Speicher>,
): Promise<void> {
  await terminateAndBillCall({
    persistEnd: typeof ende === "function" ? ende : vermerkSchritt(call, ende, store),
    hangUp: auflegen,
    bill: billThunk(finishCall, store, call.id),
    onHangUpError: beiAuflegefehler,
    callId: call.id,
  });
}

export async function beendeOhneAbrechnung(
  call: Anruf,
  { fehlergrund, ...ende }: Ende & { fehlergrund?: string },
  { store }: { store: Endespeicher },
): Promise<void> {
  const geschrieben = fehlergrund === undefined ? undefined : vermerkeFehlergrund({ store, callId: call.id, reason: fehlergrund });
  await endeSchreiben(call.id, { ...ende, grund: fehlergrund }, store);
  await geschrieben;
}
