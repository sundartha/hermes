import { config } from "../config.ts";
import * as store from "../store.js";
import { speicherBereiche } from "../store.js";
import { textePaketFuer } from "../i18n/texte-paket.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";
import { CONSULT_POLL_ABORT_MS } from "./delivery.ts";
import { consultAllowedFor } from "./gate.ts";
import { CONSULT_WAIT } from "../begriffe/rueckfrage.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import {
  callStartAnchorMs,
  consultAnswerAwaitingDelivery as consultAnswerAwaitingDeliveryOp,
  consultQuotaUsed,
} from "../store/state-ops.js";
import { sanitizeConsultQuestion } from "./question.ts";

const speicher = store;
const bereiche = speicherBereiche(store);

export const GET_CONSULT_TOOL_NAME = "get_consult";

export const CONSULT_WAIT_MS = config.tenancy.consultWaitMs;

export const CONSULT_OPEN_MS = config.tenancy.consultOpenMs;

export const CONSULT_POLL_FRESH_MS = CONSULT_POLL_ABORT_MS;

export const MAX_IN_CALL_CONSULTS_PER_CALL = 1;

function callAnswered(call) {
  return !Number.isNaN(Date.parse(call.answeredAt ?? ""));
}

export function consultClientIsPolling(call, nowMs = Date.now()) {
  return nowMs - (call.consultPolledAtMs ?? 0) <= CONSULT_POLL_FRESH_MS;
}

export function consultAnswerAwaitingDelivery(call) {
  return Boolean(consultAnswerAwaitingDeliveryOp(call));
}

export function consultAvailableFor(call, nowMs = Date.now()) {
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

export function consultFitsBillingMinute(call, nowMs = Date.now()) {
  const anchorMs = callStartAnchorMs(call);
  if (!Number.isFinite(anchorMs) || nowMs < anchorMs) return false;
  return ((nowMs - anchorMs) % MS_PER_MINUTE) + CONSULT_WAIT_MS <= MS_PER_MINUTE;
}

function logConsultAsked(callId) {
  console.log(`[consult] gestellt call=${callId} warte_ms=${String(CONSULT_WAIT_MS)} offen_ms=${String(CONSULT_OPEN_MS)}`);
}

export async function decideConsultRequest(call, toolUses) {
  const requested = toolUses.find((tu) => tu.name === GET_CONSULT_TOOL_NAME);
  if (!requested) return null;
  const loc = textePaketFuer(call);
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

export async function advanceConsultWait(call) {
  if (!config.tenancy.inCallConsultEnabled) return CONSULT_WAIT.NONE;
  return bereiche.rueckfrage.advanceInCallConsult(call.id, {
    nowMs: Date.now(),
    waitMs: CONSULT_WAIT_MS,
    openMs: CONSULT_OPEN_MS,
  });
}

export function acceptConsultAnswer(call, { eventId, facts }) {
  return speicher.answerConsult(call.id, {
    eventId,
    facts,
    nowMs: Date.now(),
    openMs: CONSULT_OPEN_MS,
  });
}
