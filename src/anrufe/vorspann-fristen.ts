import { ANRUF_AKTIV, type GespeicherterAnruf } from "../begriffe/eingang.ts";
import { STAND } from "./vorspann-bruecke.ts";
import type { VorspannZustand } from "./vorspann-bruecke.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "status">;

interface FristenSpeicher {
  setzeVorspannFrist: (frist: { tenantId: string; callId: string; frist: string; faelligAt: string }) => Promise<unknown>;
}

interface FristenKonfiguration {
  voice: {
    elevenLabsOutbound: {
      vorspannKlingelFristMs: number;
      vorspannWiedergabeFristMs: number;
      bridgeStartDeadlineMs: number;
    };
  };
}

interface FristenAuftrag {
  call: Anruf;
  store: FristenSpeicher;
  config: FristenKonfiguration;
  jetzt: () => number;
}

type ErledigtFrist = "wiedergabe" | "elBein";

const ERLEDIGT: Readonly<Record<ErledigtFrist, symbol>> = Object.freeze({ wiedergabe: STAND.WIEDERGABE, elBein: STAND.EL_BEIN });

export function setzeKlingelfrist({ call, store, config, jetzt }: FristenAuftrag): Promise<unknown> {
  const { vorspannKlingelFristMs } = config.voice.elevenLabsOutbound;
  return store.setzeVorspannFrist({
    tenantId: call.tenantId,
    callId: call.id,
    frist: "klingel",
    faelligAt: new Date(jetzt() + vorspannKlingelFristMs).toISOString(),
  });
}

export function setzeVorspannFristen({ call, store, config, jetzt }: FristenAuftrag): Promise<unknown[]> {
  const { vorspannWiedergabeFristMs, bridgeStartDeadlineMs } = config.voice.elevenLabsOutbound;
  const ab = jetzt();
  const setze = (frist: string, ms: number) =>
    store.setzeVorspannFrist({ tenantId: call.tenantId, callId: call.id, frist, faelligAt: new Date(ab + ms).toISOString() });
  return Promise.all([setze("wiedergabe", vorspannWiedergabeFristMs), setze("elBein", bridgeStartDeadlineMs)]);
}

export async function beiVorspannFrist({
  frist,
  call,
  ladeZustand,
  melde,
  beineAuf,
}: {
  frist: ErledigtFrist;
  call: Anruf;
  ladeZustand: (call: Anruf) => Promise<VorspannZustand | undefined | null>;
  melde: Readonly<Record<ErledigtFrist, () => unknown>>;
  beineAuf: (zustand: VorspannZustand) => unknown;
}): Promise<void> {
  if (call.status !== ANRUF_AKTIV) return;
  const zustand = await ladeZustand(call);
  const stand = zustand?.stand;
  if (!stand || stand.has(ERLEDIGT[frist]) || stand.has(STAND.ABGEBROCHEN) || stand.has(STAND.BRUECKE)) return;
  await melde[frist]();
  await beineAuf(zustand);
}
