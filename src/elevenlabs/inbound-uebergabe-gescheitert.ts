import { vermerkeFehlergrund } from "../telephony/call-termination.ts";

export const INBOUND_EL_GRUND = Object.freeze({
  EL_UEBERGABE_GESCHEITERT: "el_uebergabe_gescheitert",
  EL_OHNE_REGISTRIERUNG: "ohne_el_registrierung",
});

interface Vermerk {
  callId: string;
  grund: string;
  nowMs: number;
}

interface Ablage {
  store: {
    markInboundElFallback: (callId: string, zeitpunkt: string) => unknown;
    recordFailureReason: (callId: string, grund: string) => unknown;
  };
  inboundBridges: { clearDeadlines: (callId: string) => unknown };
}

export function vermerkeUebergabeGescheitert(
  { callId, grund, nowMs }: Vermerk,
  { store, inboundBridges }: Ablage,
): Promise<void> {
  const rueckfall = Promise.resolve(store.markInboundElFallback(callId, new Date(nowMs).toISOString()));
  const geschrieben = vermerkeFehlergrund({ store, callId, reason: grund });
  inboundBridges.clearDeadlines(callId);
  return Promise.all([rueckfall, geschrieben]).then(() => undefined);
}
