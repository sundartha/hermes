import { jetztDatum } from "../utils/eingang.ts";
import {
  BOOTSTRAP_TENANT_ID,
  TENANT_STATUS,
  ANRUF_AKTIV,
  ergebnisAnsicht,
} from "../begriffe/eingang.ts";
import { entferneKlammern } from "../i18n/eingang.ts";
import { setzeEnde } from "./anruf-ende.ts";
export {
  callStartAnchorMs,
  remainingMaxDurationMs,
  classifyCallTime,
  cappedEndedAtMs,
  FROM_SOURCE,
  openingLineHash,
  hasOpenInCallConsult,
  isInCallConsult,
  istKlingelRueckfrage,
} from "../begriffe/eingang.ts";
import { setzeEinmal } from "./anruf-felder.ts";
export {
  bindInboundElConversation,
  markInboundElFallback,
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
  recordWebhookAnchors,
} from "./anruf-felder.ts";
import { expireOpenConsults } from "./anruf-rueckfragen.ts";
export {
  ackConsult,
  answerConsult,
  emitConsult,
  expireOpenConsults,
  finishCallLookup,
  markConsultAskDelivered,
  recordCallLookup,
  takeLateOpeningAnswer,
  takeOpeningAnswerOrWait,
  timeOutStagedConsult,
} from "./anruf-rueckfragen.ts";
import { neuerAnruf } from "./neuer-anruf.ts";
import { getCall } from "./zustand/grundlagen.js";
export { newId, tenantsOf, findTenant, getCall } from "./zustand/grundlagen.js";
export {
  tokenCostMicroCents,
  aiCostCents,
  inputTokensOf,
  baueUsageEvent,
  PLATFORM_TTS_COST_CENTER_ID,
  convertProviderMicroToBucketCents,
} from "./zustand/nutzung.js";
import {
} from "./zustand/nummern.ts";
export {
  findNumber,
  tenantHasLiveNumber,
  startnummer,
  requestNumber,
  kaufNummer,
  platformNumberBindings,
  numberBusyReason,
  activeCallOnNumber,
  kaufAufgegebenFuer,
  redriveAgeHoldReason,
  classifyQueuedProvisioningJobs,
  tenantNumbersForErase,
  setContractEndCleanupPending,
  contractEndCleanupPending,
  tenantsPendingContractEndCleanup,
  platformHoldEscalationCandidates,
  ersatzZuAlterNummer,
  numbersDueForMonthMeter,
} from "./zustand/nummern.ts";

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

const zeitpunktDer = (bestand) => bestand.zeitpunkt ?? jetztDatum().toISOString();

export function addTranscript(s, callId, role, text) {
  const call = getCall(s, callId);
  if (!call) return false;
  call.transcript.push({ role, text: entferneKlammern(text), at: zeitpunktDer(s) });
  return true;
}

export function markAnswered(state, callId, abgehobenUm = zeitpunktDer(state)) {
  return setzeEinmal(getCall(state, callId), "answeredAt", abgehobenUm);
}

export function setCallEndedAt(s, callId, status, endedAtIso) {
  const call = getCall(s, callId);
  if (!call) return { call: null, changed: false };
  let changed = false;
  if (call.status === ANRUF_AKTIV) {
    setzeEnde(s, callId, { status, endedAt: endedAtIso });
    changed = true;
    expireOpenConsults(s, callId);
  }
  return { call, changed };
}

export function endCallRecord(state, callId, status = "completed") {
  return setCallEndedAt(state, callId, status, zeitpunktDer(state));
}

export function endCallRecordMitGrund(state, callId, { status, grund, endedAt, abgehobenUm }) {
  const ergebnis = endedAt === undefined ? endCallRecord(state, callId, status) : setCallEndedAt(state, callId, status, endedAt);
  if (ergebnis.changed && grund && !ergebnis.call.failureReason) ergebnis.call.failureReason = grund;
  if (ergebnis.changed && abgehobenUm) setzeEinmal(ergebnis.call, "answeredAt", abgehobenUm);
  return ergebnis;
}

export function markBilled(state, callId) {
  return setzeEinmal(getCall(state, callId), "billedAt", zeitpunktDer(state));
}

export function markInboxEntry(state, callId, qualifies) {
  if (!qualifies) return { call: null, changed: false };
  return setzeEinmal(getCall(state, callId), "inboxEntryAt", zeitpunktDer(state));
}

export function inboxEntryView(call, actionItemTexts) {
  return {
    call_id: call.id,
    caller: call.from ?? null,
    started_at: call.startedAt ?? null,
    ...ergebnisAnsicht(call),
    action_items: actionItemTexts,
    action_required: actionItemTexts.length > 0,
  };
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

const ACTION_ITEM_TRAILING_PUNCTUATION = /[.,;:!?\s]+$/;

export function actionItemKey(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(ACTION_ITEM_TRAILING_PUNCTUATION, "");
}

export function hasPrunedSomething(removed) {
  return Object.values(removed).some((count) => count > 0);
}
