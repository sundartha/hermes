import {
  BOOTSTRAP_TENANT_ID,
  TENANT_STATUS,
} from "../begriffe/eingang.ts";
import { endCallRecordMitGrund } from "./anruf-ende.ts";
export { endCallRecordMitGrund };
export {
  remainingMaxDurationMs,
  classifyCallTime,
  cappedEndedAtMs,
  openingLineHash,
  hasOpenInCallConsult,
  isInCallConsult,
} from "../begriffe/eingang.ts";
import { neueTranskriptzeile, zeitpunktDer } from "./anruf-felder.ts";
export {
  bindInboundElConversation,
  markAnswered,
  markBilled,
  markInboundElFallback,
  markInboxEntry,
  merkeBestaetigteZeitzone,
  recordActualSender,
  recordAnsweredUnclearReason,
  recordBridgedAt,
  recordCallControlId,
  recordCostProfile,
  recordElCallControlId,
  recordElDetectorCounts,
  recordElevenlabsConversationId,
  recordFailureReason,
  recordProviderCollectedFields,
  recordSipCallId,
} from "./anruf-felder.ts";
export {
  ackConsult,
  answerConsult,
  emitConsult,
  expireOpenConsults,
  finishCallLookup,
  recordCallLookup,
  takeLateOpeningAnswer,
  takeOpeningAnswerOrWait,
  timeOutStagedConsult,
} from "./anruf-rueckfragen.ts";
import { neuerAnruf } from "./neuer-anruf.ts";
import { getCall } from "./zustand/grundlagen.js";
export { newId, getCall } from "./zustand/grundlagen.js";

export function makeDefaultState() {
  return {
    calls: [],
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: TENANT_STATUS.ACTIVE }],
    reservations: {},
  };
}

export function createCall(s, felder) {
  const call = neuerAnruf(felder);
  s.calls.unshift(call);
  return call;
}

export function addTranscript(s, callId, role, text) {
  const call = getCall(s, callId);
  if (!call) return false;
  call.transcript.push(neueTranskriptzeile({ role, text, at: zeitpunktDer(s) }));
  return true;
}

export function setCallEndedAt(s, callId, status, endedAt) {
  return endCallRecordMitGrund(s, callId, { status, endedAt });
}

export function endCallRecord(state, callId, status = "completed") {
  return endCallRecordMitGrund(state, callId, { status });
}

export function countOutboundCallsSince(
  state,
  sinceIso,
  { requestedBy = null, tenantId = null, to = null } = {},
) {
  return state.calls.filter(
    (call) =>
      call.direction === "outbound" &&
      call.startedAt >= sinceIso &&
      (requestedBy == null || call.requestedBy === requestedBy) &&
      (tenantId == null || call.tenantId === tenantId) &&
      (to == null || call.to === to),
  ).length;
}

export function hasPrunedSomething(removed) {
  return Object.values(removed).some((count) => count > 0);
}
