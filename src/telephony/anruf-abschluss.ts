import type { AnrufZustand } from "../begriffe/anruf-zustand.ts";
import { persistEndWithReason } from "./call-termination.ts";
import type { EndeSchritt, HangUp, billThunk, terminateAndBillCall } from "./call-termination.ts";

interface Anruf {
  id: string;
  status?: string;
}

interface Abschlussgrund {
  endstatus: AnrufZustand;
  fehlergrund: string | null;
  auflegen: HangUp;
}

interface Abschlussspeicher {
  getCall: (callId: string) => unknown;
  endCallRecord: (callId: string, status: AnrufZustand) => unknown;
  recordFailureReason: (callId: string, grund: string | null) => unknown;
}

interface Abschlusswege {
  store: Abschlussspeicher;
  finishCall: Parameters<typeof billThunk>[0];
  terminateAndBillCall: typeof terminateAndBillCall;
  billThunk: typeof billThunk;
}

export async function beendeAnruf(
  call: Anruf,
  grund: Abschlussgrund,
  { store, finishCall, terminateAndBillCall, billThunk }: Abschlusswege,
): Promise<void> {
  const endeSchreiben: EndeSchritt = async () => {
    if (call.status === "active") await store.endCallRecord(call.id, grund.endstatus);
  };
  await terminateAndBillCall({
    persistEnd: persistEndWithReason({ store, callId: call.id, reason: grund.fehlergrund, endCall: endeSchreiben }),
    hangUp: grund.auflegen,
    bill: billThunk(finishCall, store, call.id),
    callId: call.id,
  });
}
