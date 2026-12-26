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
  id: string;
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
  beende: (call: Anruf, ende: { endstatus: Ende["endstatus"]; zeitpunkt: string; fehlergrund?: string }) => Promise<void>;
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
  let laeuft = false;

  const merke = ({ callId, ende }: Vermerk) => {
    const gilt = vermerke.get(callId)?.ende ?? ende;
    vermerke.set(callId, gilt ? { callId, ende: gilt } : { callId });
  };

  async function beendeNach(call: Anruf, ende: Ende | undefined): Promise<Anruf | null | undefined> {
    if (!ende) return undefined;
    const { endstatus, zeitpunkt, grund } = ende;
    await beende(call, { endstatus, zeitpunkt, ...(grund ? { fehlergrund: grund } : {}) });
    return store.leseCallUngebunden(call.id);
  }

  async function holeNach({ callId, ende }: Vermerk): Promise<boolean> {
    const gelesen = await store.leseCallUngebunden(callId);
    if (!gelesen || gelesen.billedAt) return true;
    const call = gelesen.answeredAt && gelesen.status === ANRUF_AKTIV ? await beendeNach(gelesen, ende) : gelesen;
    if (!call || (call.answeredAt && !beendet(call))) return false;
    await abrechnen(call);
    await nachAbschluss(call);
    return true;
  }

  async function runde(): Promise<void> {
    for (const vermerk of [...vermerke.values()]) {
      try {
        if (await holeNach(vermerk)) vermerke.delete(vermerk.callId);
      } catch (fehler) {
        if (gemeldet.has(vermerk.callId)) continue;
        gemeldet.add(vermerk.callId);
        console.error(NACHHOLEN_LOG, vermerk.callId, fehlerText(fehler));
      }
    }
  }

  return {
    merke,
    merkeEnde: ({ callId, ...ende }) => {
      merke({ callId, ende });
    },
    async nachholen() {
      if (laeuft) return;
      laeuft = true;
      try {
        await runde();
      } finally {
        laeuft = false;
      }
    },
  };
}
