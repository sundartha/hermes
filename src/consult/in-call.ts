import { config } from "../config.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import * as store from "../store.js";
import { speicherBereiche } from "../store.js";
import { CONSULT_WAIT } from "../begriffe/rueckfrage.ts";
import { consultAnswerAwaitingDelivery as consultAnswerAwaitingDeliveryOp } from "../store.js";
import type { TranscriptLine } from "../utils/text.ts";

interface ConsultAnruf {
  id: string;
  language?: string | undefined;
  startedAt?: string | null | undefined;
  consults?: unknown;
  transcript?: TranscriptLine[] | null | undefined;
}

interface ConsultAntwort {
  eventId: unknown;
  facts: unknown[];
}

interface Speicher {
  answerConsult: (
    callId: string,
    antwort: { eventId: unknown; facts: unknown[]; nowMs: number; openMs: number },
  ) => unknown;
}

interface Bereiche {
  rueckfrage: {
    emitConsult: (callId: string, fragen: string[]) => Promise<unknown>;
    advanceInCallConsult: (
      callId: string,
      eingabe: { nowMs: number; waitMs: number; openMs: number },
    ) => Promise<unknown>;
  };
}

const speicher: Speicher = store;
const bereiche: Bereiche = speicherBereiche(store);

export const CONSULT_WAIT_MS = config.tenancy.consultWaitMs;

export const CONSULT_OPEN_MS = config.tenancy.consultOpenMs;

export function consultAnswerAwaitingDelivery(call: ConsultAnruf): boolean {
  return Boolean(consultAnswerAwaitingDeliveryOp(call));
}

export async function advanceConsultWait(call: ConsultAnruf): Promise<unknown> {
  if (!config.tenancy.inCallConsultEnabled) return CONSULT_WAIT.NONE;
  return bereiche.rueckfrage.advanceInCallConsult(call.id, {
    nowMs: jetztMs(),
    waitMs: CONSULT_WAIT_MS,
    openMs: CONSULT_OPEN_MS,
  });
}

export function acceptConsultAnswer(call: ConsultAnruf, { eventId, facts }: ConsultAntwort): unknown {
  return speicher.answerConsult(call.id, {
    eventId,
    facts,
    nowMs: jetztMs(),
    openMs: CONSULT_OPEN_MS,
  });
}
