import { endCallRecordMitGrund } from "../../src/anrufdaten/anruf-ende.ts";
import { getCall, neueTranskriptzeile, zeitpunktDer } from "../../src/anrufdaten/anruf-felder.ts";
import { neuerAnruf } from "../../src/anrufdaten/neuer-anruf.ts";
import { BOOTSTRAP_TENANT_ID, TENANT_STATUS } from "../../src/begriffe/mandant.ts";

export { endCallRecordMitGrund, getCall };
export {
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
} from "../../src/anrufdaten/anruf-felder.ts";
export {
  ackConsult,
  answerConsult,
  emitConsult,
  expireOpenConsults,
  takeOpeningAnswerOrWait,
  timeOutStagedConsult,
} from "../../src/anrufdaten/anruf-rueckfragen.ts";

export const makeDefaultState = () => ({
  calls: [],
  tenants: [{ id: BOOTSTRAP_TENANT_ID, status: TENANT_STATUS.ACTIVE }],
  reservations: {},
});

export function createCall(zustand, felder) {
  const call = neuerAnruf(felder);
  zustand.calls.unshift(call);
  return call;
}

export function addTranscript(zustand, callId, { role, text }) {
  const call = getCall(zustand, callId);
  if (!call) return false;
  call.transcript.push(neueTranskriptzeile({ role, text, at: zeitpunktDer(zustand) }));
  return true;
}

export const setCallEndedAt = (zustand, callId, { status, endedAt }) => endCallRecordMitGrund(zustand, callId, { status, endedAt });

export const endCallRecord = (zustand, callId, status = "completed") => endCallRecordMitGrund(zustand, callId, { status });
