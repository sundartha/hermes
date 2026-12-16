import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import type { Nachbuchung } from "./metering.ts";

export const NACHHOLEN_LOG = "[billing] nachholen:";

interface Ende {
  endstatus: "completed" | "failed";
  grund: string | null;
  zeitpunkt: string;
}

interface Vermerk {
  callId: string;
  ende?: Ende;
}

interface Gelesen {
  status?: string;
  answeredAt?: string | null;
  endedAt?: string | null;
  billedAt?: string | null;
}

interface Abhaengigkeiten<Anruf extends Gelesen> {
  store: {
    leseCallUngebunden: (callId: string) => Promise<Anruf | null | undefined>;
    recordFailureReason: (callId: string, grund: string) => unknown;
  };
  nachAbschluss: (call: Anruf) => Promise<unknown>;
  schreibeEnde: (callId: string, ende: { endstatus: Ende["endstatus"]; zeitpunkt: string }) => unknown;
  abrechnen: (call: Anruf, nachbuchung: Nachbuchung) => Promise<void>;
}

export interface Nachholliste {
  merke: (vermerk: Vermerk) => void;
  merkeEnde: (fehler: Ende & { callId: string }) => void;
  nachholen: () => Promise<void>;
}

const beendet = (call: Gelesen): boolean => call.status !== ANRUF_AKTIV && Boolean(call.endedAt);

export function makeNachholliste<Anruf extends Gelesen>({ store, abrechnen, schreibeEnde, nachAbschluss }: Abhaengigkeiten<Anruf>): Nachholliste {
  const vermerke = new Map<string, Vermerk>();
  const gemeldet = new Set<string>();

  const merke = ({ callId, ende }: Vermerk) => {
    const gilt = ende ?? vermerke.get(callId)?.ende;
    vermerke.set(callId, gilt ? { callId, ende: gilt } : { callId });
  };

  async function beendeNach(callId: string, ende: Ende | undefined): Promise<Anruf | null | undefined> {
    if (!ende) return undefined;
    if (ende.grund) await store.recordFailureReason(callId, ende.grund);
    await schreibeEnde(callId, ende);
    return store.leseCallUngebunden(callId);
  }

  async function holeNach({ callId, ende }: Vermerk): Promise<boolean> {
    const gelesen = await store.leseCallUngebunden(callId);
    if (!gelesen || gelesen.billedAt) return true;
    const call = gelesen.answeredAt && gelesen.status === ANRUF_AKTIV ? await beendeNach(callId, ende) : gelesen;
    if (!call || (call.answeredAt && !beendet(call))) return false;
    await abrechnen(call, { occurredAt: call.answeredAt ?? "", ereignisVorhanden: false });
    await nachAbschluss(call);
    return true;
  }

  return {
    merke,
    merkeEnde: ({ callId, ...ende }) => {
      merke({ callId, ende });
    },
    async nachholen() {
      for (const vermerk of [...vermerke.values()]) {
        try {
          if (await holeNach(vermerk)) vermerke.delete(vermerk.callId);
        } catch (fehler) {
          if (gemeldet.has(vermerk.callId)) continue;
          gemeldet.add(vermerk.callId);
          console.error(NACHHOLEN_LOG, vermerk.callId, fehlerText(fehler));
        }
      }
    },
  };
}
