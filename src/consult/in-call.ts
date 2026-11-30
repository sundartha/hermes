import { config } from "../config.ts";
import * as store from "../store.js";
import { speicherBereiche } from "../store.js";
import { textePaketFuer } from "../i18n/texte-paket.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";
import { CONSULT_POLL_ABORT_MS } from "./delivery.ts";
import { consultAllowedFor } from "./gate.ts";
import { CONSULT_WAIT } from "../begriffe/rueckfrage.ts";
import {
  callStartAnchorMs,
  consultAnswerAwaitingDelivery as consultAnswerAwaitingDeliveryOp,
  consultQuotaUsed,
} from "../store/state-ops.js";
import { sanitizeConsultQuestion } from "./question.ts";
import type { TranscriptLine } from "../utils/text.ts";

interface AnrufSicht {
  id: string;
  tenantId: string;
  direction?: string;
  status?: string;
  language?: string;
  answeredAt?: string;
  consultPolledAtMs?: number;
  transcript?: TranscriptLine[];
}

interface ToolAufruf {
  name: string;
  input?: { question?: unknown };
}

interface Zugesagt {
  accepted: true;
  speech: string;
}

interface Abgelehnt {
  accepted: false;
  toolResult: string;
}

interface Speicher {
  resolveProfile: (tenantId: string) => unknown;
  answerConsult: (
    callId: string,
    eingabe: { eventId: string; facts: unknown[]; nowMs: number; openMs: number },
  ) => AnnahmeErgebnis;
}

interface AnnahmeErgebnis {
  call: unknown;
  changed: boolean;
  outcome: string;
  mergedFacts: number;
}

interface WarteErgebnis {
  call: unknown;
  changed: boolean;
  wait: string;
}

interface Bereiche {
  rueckfrage: {
    emitConsult: (callId: string, fragen: string[]) => Promise<unknown>;
    advanceInCallConsult: (
      callId: string,
      eingabe: { nowMs: number; waitMs: number; openMs: number },
    ) => Promise<WarteErgebnis>;
  };
}

const speicher: Speicher = store;
const bereiche: Bereiche = speicherBereiche(store);

export const GET_CONSULT_TOOL_NAME = "get_consult";

export const CONSULT_WAIT_MS = config.tenancy.consultWaitMs;

export const CONSULT_OPEN_MS = config.tenancy.consultOpenMs;

export const CONSULT_POLL_FRESH_MS = CONSULT_POLL_ABORT_MS;

export const MAX_IN_CALL_CONSULTS_PER_CALL = 1;

function callAnswered(call: AnrufSicht): boolean {
  return !Number.isNaN(Date.parse(call.answeredAt ?? ""));
}

export function consultClientIsPolling(call: AnrufSicht, nowMs = Date.now()): boolean {
  return nowMs - (call.consultPolledAtMs ?? 0) <= CONSULT_POLL_FRESH_MS;
}

export function consultAnswerAwaitingDelivery(call: AnrufSicht): boolean {
  return Boolean(consultAnswerAwaitingDeliveryOp(call));
}

export function consultAvailableFor(call: AnrufSicht, nowMs = Date.now()): boolean {
  return (
    config.tenancy.inCallConsultEnabled &&
    consultAllowedFor(speicher.resolveProfile(call.tenantId)) &&
    call.direction === "outbound" &&
    call.status === "active" &&
    callAnswered(call) &&
    consultClientIsPolling(call, nowMs) &&
    consultQuotaUsed(call) < MAX_IN_CALL_CONSULTS_PER_CALL
  );
}

export function consultFitsBillingMinute(call: AnrufSicht, nowMs = Date.now()): boolean {
  const anchorMs = callStartAnchorMs(call);
  if (!Number.isFinite(anchorMs) || nowMs < anchorMs) return false;
  return ((nowMs - anchorMs) % MS_PER_MINUTE) + CONSULT_WAIT_MS <= MS_PER_MINUTE;
}

function logConsultAsked(callId: string) {
  console.log(`[consult] gestellt call=${callId} warte_ms=${String(CONSULT_WAIT_MS)} offen_ms=${String(CONSULT_OPEN_MS)}`);
}

export async function decideConsultRequest(call: AnrufSicht, toolUses: ToolAufruf[]): Promise<Zugesagt | Abgelehnt | null> {
  const requested = toolUses.find((tu) => tu.name === GET_CONSULT_TOOL_NAME);
  if (!requested) return null;
  const loc = textePaketFuer(call);
  const declined: Abgelehnt = { accepted: false, toolResult: loc.prompt.turnControl.consultDeclined };
  if (toolUses.length > 1) return declined;
  if (!consultAvailableFor(call)) return declined;
  if (!consultFitsBillingMinute(call)) return declined;
  const question = sanitizeConsultQuestion(requested.input?.question, call.transcript);
  if (!question) return declined;
  await bereiche.rueckfrage.emitConsult(call.id, [question]);
  logConsultAsked(call.id);
  return { accepted: true, speech: loc.consultFillerSpeech };
}

export async function advanceConsultWait(call: AnrufSicht): Promise<string | WarteErgebnis> {
  if (!config.tenancy.inCallConsultEnabled) return CONSULT_WAIT.NONE;
  return bereiche.rueckfrage.advanceInCallConsult(call.id, {
    nowMs: Date.now(),
    waitMs: CONSULT_WAIT_MS,
    openMs: CONSULT_OPEN_MS,
  });
}

export function acceptConsultAnswer(call: AnrufSicht, { eventId, facts }: { eventId: string; facts: unknown[] }): AnnahmeErgebnis {
  return speicher.answerConsult(call.id, {
    eventId,
    facts,
    nowMs: Date.now(),
    openMs: CONSULT_OPEN_MS,
  });
}
