import { fehlerText } from "../utils/fehler-text.ts";
import { MS_PER_HOUR } from "../utils/timer.ts";
import type { Nachbuchung } from "./metering.ts";

const FENSTER_STUNDEN = 72;
const FENSTER_MS = FENSTER_STUNDEN * MS_PER_HOUR;

export const NACHBUCHEN_LOG = "[billing] nachbuchen:";

interface Nachbuchlauf {
  nachbuchen: () => Promise<void>;
}

interface OffenerAnruf<Anruf> {
  call: Anruf;
  ereignisVorhanden: boolean;
}

interface Abhaengigkeiten<Anruf> {
  store: { offeneSprachminuten: (seitIso: string) => Promise<OffenerAnruf<Anruf>[]> };
  abrechnen: (call: Anruf, nachbuchung: Nachbuchung) => Promise<void>;
  now: () => number;
}

export function makeNachbuchlauf<Anruf extends { answeredAt: string }>({ store, abrechnen, now }: Abhaengigkeiten<Anruf>): Nachbuchlauf {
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
