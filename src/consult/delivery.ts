import { makeKonsultPlaetze, jetztMs, schlafe } from "../utils/eingang.ts";
import { ANRUF_AKTIV, AUSWERTUNG } from "../begriffe/eingang.ts";
import type { AnrufAenderungen } from "./aenderungen.ts";

interface KonsultPlaetze {
  belegen(anfrage: {
    callId: string;
    tenantId: string;
    jeAnruf: number;
    jeMandant: number;
    haltefristMs: number;
  }): Promise<number | null>;
  freigeben(platzId: number): Promise<void>;
}

interface Rueckfrage {
  id: string;
  questions: unknown[];
}

interface RueckfrageStand {
  consult: Rueckfrage | null | undefined;
  status: string | null;
  auswertung?: unknown;
}

type RueckfrageLeser = (
  callId: string,
  tenantId: string,
  afterEventId: string | null | undefined,
) => Promise<RueckfrageStand>;

interface AnrufSicht {
  status?: string;
  auswertung?: unknown;
}

interface ZustellSpeicher {
  pendingConsult(
    callId: string,
    afterEventId: string | null | undefined,
  ): Rueckfrage | null | undefined | Promise<Rueckfrage | null | undefined>;
  leseCallUngebunden(callId: string): Promise<AnrufSicht | null | undefined>;
  konsultPlaetze?: KonsultPlaetze;
  rueckfrageGelesen?: RueckfrageLeser;
}

interface ZustellOptionen {
  store: ZustellSpeicher;
  aenderungen: AnrufAenderungen;
  konsultPlaetze?: KonsultPlaetze;
  holdMs?: number;
  webhookHoldMs?: number;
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
  withOpenSlot(
    callId: string,
    tenantId: string,
    run: () => Promise<unknown>,
  ): Promise<{ granted: boolean; value: unknown }>;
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
export const MAX_OPEN_POLLS_PER_CALL = 2;
export const MAX_OPEN_POLLS_PER_TENANT = 4;

export const CONSULT_EVENT = Object.freeze({
  CONSULT: "consult",
  EVALUATING: "evaluating",
  DONE: "done",
  NONE: "none",
});

const NO_SLOT = Object.freeze({ granted: false, value: null });

const NO_EVENT = Object.freeze({ event: CONSULT_EVENT.NONE, eventId: null, questions: [] });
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
  konsultPlaetze = store.konsultPlaetze ?? makeKonsultPlaetze(),
  holdMs = CONSULT_POLL_HOLD_MS,
  webhookHoldMs = holdMs,
  tickMs = CONSULT_POLL_TICK_MS,
  rueckfrageGelesen = store.rueckfrageGelesen ?? rueckfrageAusSpeicher(store),
}: ZustellOptionen): KonsultZustellung {
  let draining = false;

  const claimSlot = (callId: string, tenantId: string, haltefristMs: number) =>
    konsultPlaetze.belegen({
      callId,
      tenantId,
      jeAnruf: MAX_OPEN_POLLS_PER_CALL,
      jeMandant: MAX_OPEN_POLLS_PER_TENANT,
      haltefristMs: haltefristMs + CONSULT_POLL_ABORT_MARGIN_MS,
    });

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
    const platzId = await claimSlot(callId, tenantId, holdMs);
    if (platzId === null) return NO_EVENT;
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
      await konsultPlaetze.freigeben(platzId);
    }
  }

  async function withOpenSlot(
    callId: string,
    tenantId: string,
    run: () => Promise<unknown>,
  ): Promise<{ granted: boolean; value: unknown }> {
    const platzId = await claimSlot(callId, tenantId, webhookHoldMs);
    if (platzId === null) return NO_SLOT;
    try {
      return { granted: true, value: await run() };
    } finally {
      await konsultPlaetze.freigeben(platzId);
    }
  }

  return {
    waitForEvent,
    withOpenSlot,
    releaseOpenPolls() {
      draining = true;
    },
    isDraining: () => draining,
  };
}
