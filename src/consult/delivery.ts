import { jetztMs, schlafe } from "../utils/eingang.ts";
import { ANRUF_AKTIV, AUSWERTUNG, type GespeicherterAnruf, type GespeicherteRueckfrage } from "../begriffe/eingang.ts";
import type { AnrufAenderungen } from "./aenderungen.ts";

type Rueckfrage = Pick<GespeicherteRueckfrage, "id" | "questions">;

type AnrufSicht = Pick<GespeicherterAnruf, "status" | "auswertung">;

interface RueckfrageStand {
  consult: Rueckfrage | null | undefined;
  status: AnrufSicht["status"] | null;
  auswertung: AnrufSicht["auswertung"] | undefined;
}

type RueckfrageLeser = (
  callId: string,
  tenantId: string,
  afterEventId: string | null | undefined,
) => Promise<RueckfrageStand>;

interface ZustellSpeicher {
  pendingConsult(
    callId: string,
    afterEventId: string | null | undefined,
  ): Rueckfrage | null | undefined | Promise<Rueckfrage | null | undefined>;
  leseCallUngebunden(callId: string): Promise<AnrufSicht | null | undefined>;
  rueckfrageGelesen?: RueckfrageLeser;
}

interface ZustellOptionen {
  store: ZustellSpeicher;
  aenderungen: AnrufAenderungen;
  holdMs?: number;
  tickMs?: number;
  rueckfrageGelesen?: RueckfrageLeser;
}

interface KonsultEreignis {
  event: string;
  eventId: string | null;
  questions: readonly unknown[];
}

interface KonsultZustellung {
  waitForEvent(anfrage: WarteAnfrage): Promise<KonsultEreignis>;
  releaseOpenPolls(): void;
  isDraining(): boolean;
}

interface WarteAnfrage {
  callId: string;
  tenantId: string;
  afterEventId?: string | null;
  signal?: AbortSignal;
}

export const CONSULT_POLL_HOLD_MS = 22000;
export const CONSULT_POLL_TICK_MS = 250;
export const CONSULT_POLL_ABORT_MARGIN_MS = 3000;
export const CONSULT_POLL_ABORT_MS = CONSULT_POLL_HOLD_MS + CONSULT_POLL_ABORT_MARGIN_MS;

export const CONSULT_EVENT = Object.freeze({
  CONSULT: "consult",
  EVALUATING: "evaluating",
  DONE: "done",
  NONE: "none",
});

export const NO_EVENT = Object.freeze({ event: CONSULT_EVENT.NONE, eventId: null, questions: [] });
const EVALUATING_EVENT = Object.freeze({ event: CONSULT_EVENT.EVALUATING, eventId: null, questions: [] });
const DONE_EVENT = Object.freeze({ event: CONSULT_EVENT.DONE, eventId: null, questions: [] });

const rueckfrageAusSpeicher =
  (store: ZustellSpeicher): RueckfrageLeser =>
  async (callId, _tenantId, afterEventId) => {
    const consult = await store.pendingConsult(callId, afterEventId);
    const call = await store.leseCallUngebunden(callId);
    return { consult, status: call?.status ?? null, auswertung: call?.auswertung };
  };

export function makeConsultDelivery({
  store,
  aenderungen,
  holdMs = CONSULT_POLL_HOLD_MS,
  tickMs = CONSULT_POLL_TICK_MS,
  rueckfrageGelesen = store.rueckfrageGelesen ?? rueckfrageAusSpeicher(store),
}: ZustellOptionen): KonsultZustellung {
  let draining = false;

  async function currentEvent(
    callId: string,
    tenantId: string,
    afterEventId: string | null | undefined,
  ): Promise<KonsultEreignis> {
    const { consult, status, auswertung } = await rueckfrageGelesen(callId, tenantId, afterEventId);
    if (consult)
      return {
        event: CONSULT_EVENT.CONSULT,
        eventId: consult.id,
        questions: consult.questions,
      };
    if (status === null || status === ANRUF_AKTIV) return NO_EVENT;
    return auswertung === AUSWERTUNG.OFFEN ? EVALUATING_EVENT : DONE_EVENT;
  }

  async function waitForEvent({
    callId,
    tenantId,
    afterEventId,
    signal,
  }: WarteAnfrage): Promise<KonsultEreignis> {
    const deadline = jetztMs() + holdMs;
    const anmeldung = aenderungen.anmelden(callId, () => currentEvent(callId, tenantId, afterEventId));
    try {
      for (;;) {
        const event = (await anmeldung.liesBeiAenderung()) ?? NO_EVENT;
        if (event.event === CONSULT_EVENT.CONSULT || event.event === CONSULT_EVENT.DONE) return event;
        if (draining || signal?.aborted || jetztMs() >= deadline) return event;
        await schlafe(tickMs);
      }
    } finally {
      anmeldung.abmelden();
    }
  }

  return {
    waitForEvent,
    releaseOpenPolls() {
      draining = true;
    },
    isDraining: () => draining,
  };
}
