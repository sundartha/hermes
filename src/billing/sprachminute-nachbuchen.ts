import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import { fehlerText, MS_PER_HOUR } from "../utils/eingang.ts";
import type { Nachbuchung } from "./metering.ts";

const FENSTER_STUNDEN = 72;
const FENSTER_MS = FENSTER_STUNDEN * MS_PER_HOUR;

export const NACHBUCHEN_LOG = "[billing] nachbuchen:";

interface AbgehobenerAnruf {
  answeredAt: NonNullable<GespeicherterAnruf["answeredAt"]>;
}

interface Nachbuchlauf {
  nachbuchen: () => Promise<void>;
}

export interface OffenerAnruf<Anruf> {
  call: Anruf;
  ereignisVorhanden: boolean;
}

interface Abhaengigkeiten<Anruf> {
  store: { offeneSprachminuten: (seitIso: string) => Promise<OffenerAnruf<Anruf>[]> };
  abrechnen: (call: Anruf, nachbuchung: Nachbuchung) => Promise<void>;
  now: () => number;
}

export function makeNachbuchlauf<Anruf extends AbgehobenerAnruf>({ store, abrechnen, now }: Abhaengigkeiten<Anruf>): Nachbuchlauf {
  return {
    async nachbuchen() {
      const seitIso = new Date(now() - FENSTER_MS).toISOString();
      for (const { call, ereignisVorhanden } of await store.offeneSprachminuten(seitIso)) {
        await abrechnen(call, { occurredAt: call.answeredAt, ereignisVorhanden }).catch((err: unknown) => {
          console.error(NACHBUCHEN_LOG, fehlerText(err));
        });
      }
    },
  };
}
