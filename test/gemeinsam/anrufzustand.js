import { BOOTSTRAP_TENANT_ID, TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { anrufFelder, anrufRueckfragen, endCallRecordMitGrund, neuerAnruf } from "../../src/store/eingang.js";

export { endCallRecordMitGrund };
export const {
  bindInboundElConversation,
  markAnswered,
  markBilled,
  markInboundElFallback,
  merkeBestaetigteZeitzone,
  recordActualSender,
  recordAnsweredUnclearReason,
  recordCostProfile,
  recordFailureReason,
  recordProviderCollectedFields,
  recordSipCallId,
} = anrufFelder;
export const {
  ackConsult,
  answerConsult,
  emitConsult,
  expireOpenConsults,
  takeOpeningAnswerOrWait,
  timeOutStagedConsult,
} = anrufRueckfragen;

export const makeDefaultState = () => ({
  calls: [],
  tenants: [{ id: BOOTSTRAP_TENANT_ID, status: TENANT_STATUS.ACTIVE }],
  reservations: {},
});

export const getCall = (zustand, id) => zustand.calls.find((call) => call.id === id || call.twilioSid === id) ?? null;

export function createCall(zustand, felder) {
  const call = neuerAnruf(felder);
  zustand.calls.unshift(call);
  return call;
}

export function addTranscript(zustand, callId, { role, text }) {
  const call = getCall(zustand, callId);
  if (!call) return false;
  call.transcript.push(anrufFelder.neueTranskriptzeile({ role, text, at: anrufFelder.zeitpunktDer(zustand) }));
  return true;
}

export const setCallEndedAt = (zustand, callId, { status, endedAt }) => endCallRecordMitGrund(zustand, callId, { status, endedAt });

export const endCallRecord = (zustand, callId, status = "completed") => endCallRecordMitGrund(zustand, callId, { status });
