import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { fehlerText } from "../utils/fehler-text.ts";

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
  };
  nachAbschluss: (call: Anruf) => Promise<unknown>;
  beende: (callId: string, ende: { endstatus: Ende["endstatus"]; zeitpunkt: string; fehlergrund?: string }) => unknown;
  abrechnen: (call: Anruf) => Promise<void>;
}

export interface Nachholliste {
  merke: (vermerk: Vermerk) => void;
  merkeEnde: (fehler: Ende & { callId: string }) => void;
  nachholen: () => Promise<void>;
}

const beendet = (call: Gelesen): boolean => call.status !== ANRUF_AKTIV && Boolean(call.endedAt);

export function makeNachholliste<Anruf extends Gelesen>({ store, abrechnen, beende, nachAbschluss }: Abhaengigkeiten<Anruf>): Nachholliste {
  const vermerke = new Map<string, Vermerk>();
  const gemeldet = new Set<string>();

  const merke = ({ callId, ende }: Vermerk) => {
    const gilt = ende ?? vermerke.get(callId)?.ende;
    vermerke.set(callId, gilt ? { callId, ende: gilt } : { callId });
  };

  async function beendeNach(callId: string, ende: Ende | undefined): Promise<Anruf | null | undefined> {
    if (!ende) return undefined;
    const { endstatus, zeitpunkt, grund } = ende;
    await beende(callId, { endstatus, zeitpunkt, ...(grund ? { fehlergrund: grund } : {}) });
    return store.leseCallUngebunden(callId);
  }

  async function holeNach({ callId, ende }: Vermerk): Promise<boolean> {
    const gelesen = await store.leseCallUngebunden(callId);
    if (!gelesen || gelesen.billedAt) return true;
    const laeuftNoch = gelesen.status === ANRUF_AKTIV && (Boolean(gelesen.answeredAt) || Boolean(ende));
    const call = laeuftNoch ? await beendeNach(callId, ende) : gelesen;
    if (!call || (call.answeredAt && !beendet(call))) return false;
    await abrechnen(call);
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
