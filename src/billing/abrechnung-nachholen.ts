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
  beende: (callId: string, ende: { endstatus: Ende["endstatus"]; zeitpunkt: string; fehlergrund?: string; beiGewonnen: () => void }) => unknown;
  schliesseAb: (call: Anruf) => Promise<void>;
  abrechnen: (call: Anruf) => Promise<void>;
}

export interface Nachholliste {
  merke: (vermerk: Vermerk) => void;
  merkeEnde: (fehler: Ende & { callId: string }) => void;
  nachholen: () => Promise<void>;
}

const beendet = (call: Gelesen): boolean => call.status !== ANRUF_AKTIV && Boolean(call.endedAt);

export function makeNachholliste<Anruf extends Gelesen>({ store, abrechnen, beende, schliesseAb, nachAbschluss }: Abhaengigkeiten<Anruf>): Nachholliste {
  interface Offen {
    call: Anruf | null | undefined;
    abschluss: (call: Anruf) => Promise<void>;
  }

  const vermerke = new Map<string, Vermerk>();
  const gemeldet = new Set<string>();

  const merke = ({ callId, ende }: Vermerk) => {
    const gilt = vermerke.get(callId)?.ende ?? ende;
    vermerke.set(callId, gilt ? { callId, ende: gilt } : { callId });
  };

  async function beendeNach(callId: string, { endstatus, zeitpunkt, grund }: Ende): Promise<Offen> {
    let abschluss = abrechnen;
    const beiGewonnen = () => {
      abschluss = schliesseAb;
    };
    await beende(callId, { endstatus, zeitpunkt, beiGewonnen, ...(grund ? { fehlergrund: grund } : {}) });
    return { call: await store.leseCallUngebunden(callId), abschluss };
  }

  async function offenerAbschluss(gelesen: Anruf, { callId, ende }: Vermerk): Promise<Offen> {
    if (!gelesen.answeredAt || gelesen.status !== ANRUF_AKTIV) return { call: gelesen, abschluss: abrechnen };
    return ende ? beendeNach(callId, ende) : { call: null, abschluss: abrechnen };
  }

  async function holeNach(vermerk: Vermerk): Promise<boolean> {
    const gelesen = await store.leseCallUngebunden(vermerk.callId);
    if (!gelesen || gelesen.billedAt) return true;
    const { call, abschluss } = await offenerAbschluss(gelesen, vermerk);
    if (!call || (call.answeredAt && !beendet(call))) return false;
    await abschluss(call);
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
