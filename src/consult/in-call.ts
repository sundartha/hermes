import { config } from "../config.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import * as store from "../store.js";
import { speicherBereiche } from "../store.js";
import { kundentext } from "../i18n/kundentext.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";
import { CONSULT_POLL_ABORT_MS } from "./delivery.ts";
import { consultAllowedFor } from "./gate.ts";
import { CONSULT_WAIT } from "../begriffe/rueckfrage.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { callStartAnchorMs } from "../begriffe/anrufdauer.ts";
import {
  consultAnswerAwaitingDelivery as consultAnswerAwaitingDeliveryOp,
  consultQuotaUsed,
} from "../store/state-ops.js";
import { sanitizeConsultQuestion } from "./question.ts";
import type { TranscriptLine } from "../utils/text.ts";

interface ConsultAnruf {
  id: string;
  tenantId?: string | undefined;
  language?: string | undefined;
  direction?: unknown;
  status?: unknown;
  answeredAt?: string | null | undefined;
  startedAt?: string | null | undefined;
  consultPolledAtMs?: number | null | undefined;
  consults?: unknown;
  transcript?: TranscriptLine[] | null | undefined;
}

interface Werkzeugaufruf {
  name?: string | undefined;
  input?: { question?: unknown } | null | undefined;
}

interface ConsultAntwort {
  eventId: unknown;
  facts: unknown[];
}

interface ConsultEntscheid {
  accepted: boolean;
  toolResult?: string;
  speech?: string;
}

interface Speicher {
  resolveProfile: (tenantId: string | undefined) => unknown;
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

export const GET_CONSULT_TOOL_NAME = "get_consult";

export const CONSULT_WAIT_MS = config.tenancy.consultWaitMs;

export const CONSULT_OPEN_MS = config.tenancy.consultOpenMs;

export const CONSULT_POLL_FRESH_MS = CONSULT_POLL_ABORT_MS;

export const MAX_IN_CALL_CONSULTS_PER_CALL = 1;

function callAnswered(call: ConsultAnruf): boolean {
  return !Number.isNaN(Date.parse(call.answeredAt ?? ""));
}

export function consultClientIsPolling(call: ConsultAnruf, nowMs = jetztMs()): boolean {
  return nowMs - (call.consultPolledAtMs ?? 0) <= CONSULT_POLL_FRESH_MS;
}

export function consultAnswerAwaitingDelivery(call: ConsultAnruf): boolean {
  return Boolean(consultAnswerAwaitingDeliveryOp(call));
}

export function consultAvailableFor(call: ConsultAnruf, nowMs = jetztMs()): boolean {
  return (
    config.tenancy.inCallConsultEnabled &&
    consultAllowedFor(speicher.resolveProfile(call.tenantId)) &&
    call.direction === "outbound" &&
    call.status === ANRUF_AKTIV &&
    callAnswered(call) &&
    consultClientIsPolling(call, nowMs) &&
    consultQuotaUsed(call) < MAX_IN_CALL_CONSULTS_PER_CALL
  );
}

export function consultFitsBillingMinute(call: ConsultAnruf, nowMs = jetztMs()): boolean {
  const anchorMs = callStartAnchorMs(call);
  if (!Number.isFinite(anchorMs) || nowMs < anchorMs) return false;
  return ((nowMs - anchorMs) % MS_PER_MINUTE) + CONSULT_WAIT_MS <= MS_PER_MINUTE;
}

function logConsultAsked(callId: string): void {
  console.log(`[consult] gestellt call=${callId} warte_ms=${String(CONSULT_WAIT_MS)} offen_ms=${String(CONSULT_OPEN_MS)}`);
}

export async function decideConsultRequest(call: ConsultAnruf, toolUses: Werkzeugaufruf[]): Promise<ConsultEntscheid | null> {
  const requested = toolUses.find((tu) => tu.name === GET_CONSULT_TOOL_NAME);
  if (!requested) return null;
  const loc = kundentext(call.language, (paket) => paket);
  const declined = { accepted: false, toolResult: loc.prompt.turnControl.consultDeclined };
  if (toolUses.length > 1) return declined;
  if (!consultAvailableFor(call)) return declined;
  if (!consultFitsBillingMinute(call)) return declined;
  const question = sanitizeConsultQuestion(requested.input?.question, call.transcript);
  if (!question) return declined;
  await bereiche.rueckfrage.emitConsult(call.id, [question]);
  logConsultAsked(call.id);
  return { accepted: true, speech: loc.consultFillerSpeech };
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
