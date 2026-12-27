import { ANRUF_AKTIV } from "../begriffe/eingang.ts";
import {
  meldeVorspannAbgespielt,
  meldeVorspannMessung,
  meldeVorspannRueckfall,
  statusUrsache,
  VORSPANN_WAHL_GRUND,
} from "../elevenlabs/registry.ts";
import type { MeldeErledigt } from "./ende-anspruch.ts";
import type { Anruf } from "./vorspann-ablauf-typen.ts";

export type Stand = Map<symbol | undefined, number>;

export type Bein = string | null | undefined;

interface StandMarken {
  readonly ABGEHOBEN: symbol;
  readonly WIEDERGABE: symbol;
  readonly EL_BEIN: symbol;
  readonly BRUECKE: symbol;
  readonly ABGEBROCHEN: symbol;
  readonly [name: string]: symbol;
}

export interface VorspannZustand {
  calleeId: Bein;
  elBeinId?: string;
  stand: Stand;
  aufgelegt: Set<Bein>;
  token?: string;
  text?: string;
}

interface BrueckenAnruf {
  id: string;
  tenantId: string;
  provider?: string;
  status?: string;
  elCallControlId?: string;
}

interface Steuerung {
  bridge: (calleeId: Bein, ziel: { zielId: string | undefined }) => Promise<unknown>;
}

interface BrueckenAuftrag {
  call: BrueckenAnruf;
  zustand: VorspannZustand;
}

interface EreignisAuftrag extends BrueckenAuftrag {
  meldeErledigt?: MeldeErledigt | undefined;
}

interface WiedergabeEndeAuftrag extends EreignisAuftrag {
  ereignis: { wiedergabeStatus?: string | null };
}

export interface VorspannBruecke {
  beiElAngenommen: (auftrag: EreignisAuftrag) => Promise<void>;
  beiWiedergabeEnde: (auftrag: WiedergabeEndeAuftrag) => Promise<void>;
}


interface BrueckenAbhaengigkeiten {
  voiceControl: (provider: string | undefined) => Steuerung;
  store: {
    leseCall: (callId: string) => Promise<Anruf>;
    recordBridgedAt: (callId: string, zeitpunkt: string) => Promise<unknown>;
    addTranscript: (callId: string, rolle: string, text: string | undefined) => Promise<unknown>;
  };
  ttsStore: { release: (token: string | undefined) => unknown };
  vorspannZustand: {
    beanspruecheMarke: (anfrage: { tenantId: string; callId: string; marke: string | undefined; ms: number }) => Promise<Record<string, number> | null | undefined>;
  };
  legeBeideBeineAuf: (auftrag: BrueckenAuftrag) => Promise<void>;
  vermerkeElFehler: (call: BrueckenAnruf) => Promise<unknown>;
  vermerkeNichtAbgespielt: (call: BrueckenAnruf) => unknown;
  logFehler: (schritt: string, callId: string, fehler: unknown) => void;
  now: () => number;
}

const WIEDERGABE_VOLLSTAENDIG = "completed";
export const STAND: StandMarken = Object.freeze({
  ABGEHOBEN: Symbol(),
  WIEDERGABE: Symbol(),
  EL_BEIN: Symbol(),
  BRUECKE: Symbol(),
  ABGEBROCHEN: Symbol(),
});

const nameDerMarke = (marke: symbol | undefined): string | undefined => Object.entries(STAND).find(([, kandidat]) => kandidat === marke)?.[0];

export const standNachObjekt = (stand: Stand): Record<string, number> => Object.fromEntries([...stand].map(([marke, ms]) => [String(nameDerMarke(marke)), ms]));
export const standAusObjekt = (objekt: Record<string, number>): Stand => new Map(Object.entries(objekt).map(([name, ms]) => [STAND[name], ms]));

export const elBeinVon = (call: BrueckenAnruf, zustand: VorspannZustand): string | undefined => call.elCallControlId ?? zustand.elBeinId;

const standName = (marke: symbol): string | undefined => nameDerMarke(marke);

export const messeSeit = ({
  callId,
  messung,
  bezug,
  stand,
  seit,
  jetzt,
}: {
  callId: string;
  messung: string;
  bezug: string;
  stand: Stand;
  seit: symbol;
  jetzt: number;
}): void => {
  meldeVorspannMessung({ callId, messung, bezug, ms: jetzt - Number(stand.get(seit)) });
};

export function makeVorspannBruecke({
  voiceControl,
  store,
  ttsStore,
  vorspannZustand,
  legeBeideBeineAuf,
  vermerkeElFehler,
  vermerkeNichtAbgespielt,
  logFehler,
  now,
}: BrueckenAbhaengigkeiten): VorspannBruecke {
  async function beanspruche({ call, zustand, marke }: BrueckenAuftrag & { marke: symbol }): Promise<boolean> {
    const stand = await vorspannZustand.beanspruecheMarke({
      tenantId: call.tenantId,
      callId: call.id,
      marke: standName(marke),
      ms: now(),
    });
    if (stand) standAusObjekt(stand).forEach((ms, name) => zustand.stand.set(name, ms));
    return Boolean(stand);
  }

  async function bruecke({ call, zustand, meldeErledigt }: EreignisAuftrag): Promise<void> {
    const { stand } = zustand;
    if (!stand.has(STAND.WIEDERGABE) || !stand.has(STAND.EL_BEIN) || stand.has(STAND.BRUECKE) || stand.has(STAND.ABGEBROCHEN)) return;
    if (call.status !== ANRUF_AKTIV) return;
    if (!(await beanspruche({ call, zustand, marke: STAND.BRUECKE }))) return;
    meldeErledigt?.(true);
    const steuerung = voiceControl(call.provider);
    try {
      await steuerung.bridge(zustand.calleeId, { zielId: elBeinVon(call, zustand) ?? (await store.leseCall(call.id)).elCallControlId });
    } catch (fehler) {
      logFehler("bruecke", call.id, fehler);
      await vermerkeElFehler(call);
      return legeBeideBeineAuf({ call, zustand });
    }
    messeSeit({ callId: call.id, messung: "bridge", bezug: "ms_seit_vorspann_ende", stand, seit: STAND.WIEDERGABE, jetzt: now() });
    await store.recordBridgedAt(call.id, new Date(now()).toISOString());
  }

  async function beiElAngenommen({ call, zustand, meldeErledigt }: EreignisAuftrag): Promise<void> {
    if (await beanspruche({ call, zustand, marke: STAND.EL_BEIN })) {
      messeSeit({ callId: call.id, messung: "el_angenommen", bezug: "ms_seit_abheben", stand: zustand.stand, seit: STAND.ABGEHOBEN, jetzt: now() });
    }
    await bruecke({ call, zustand, meldeErledigt });
  }

  async function beiWiedergabeEnde({ call, zustand, ereignis, meldeErledigt }: WiedergabeEndeAuftrag): Promise<void> {
    ttsStore.release(zustand.token);
    if (zustand.stand.has(STAND.ABGEBROCHEN)) return;
    if (ereignis.wiedergabeStatus !== WIEDERGABE_VOLLSTAENDIG) {
      meldeErledigt?.(true);
      logFehler("wiedergabe", call.id, new Error(`Status ${String(ereignis.wiedergabeStatus)}`));
      meldeVorspannRueckfall({ callId: call.id, grund: VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT, ursache: statusUrsache(ereignis.wiedergabeStatus) });
      vermerkeNichtAbgespielt(call);
      return legeBeideBeineAuf({ call, zustand });
    }
    if (await beanspruche({ call, zustand, marke: STAND.WIEDERGABE })) {
      try {
        await store.addTranscript(call.id, "agent", zustand.text);
      } catch (fehler) {
        meldeErledigt?.(true);
        logFehler("transkript", call.id, fehler);
        return legeBeideBeineAuf({ call, zustand });
      }
      meldeVorspannAbgespielt(call.id);
    }
    await bruecke({ call, zustand, meldeErledigt });
  }

  return { beiElAngenommen, beiWiedergabeEnde };
}
