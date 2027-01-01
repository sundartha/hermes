import {
  type AnrufBeendetZustand,
  type Anrufkontext,
  type Anrufmandat,
  type Auswertung,
  type BestaetigteZeitzone,
  type Detektorzahlen,
  type GespeicherteRueckfrage,
  type GespeicherterAnruf,
  type Nachschlageeintrag,
  ANRUF_AKTIV,
  anrufZustandVon,
  ergebnisAusBestand,
} from "../begriffe/eingang.ts";

interface ImmerGelesen {
  id: string;
  tenant_id: string;
  twilio_sid: string | null;
  direction: string;
  from_e164: string | null;
  to_e164: string | null;
  goal: string | null;
  opening_line: string | null;
  opening_line_sha256: string | null;
  briefing: string | null;
  constraints: string | null;
  context: Anrufkontext | null;
  mandate: Anrufmandat | null;
  caller_name: string | null;
  language: string;
  language_explicit: boolean;
  recipient_name: string | null;
  max_duration_s: number | null;
  minutenfaktor: string;
  requested_by: string | null;
  provider: string | null;
  started_at: string;
  answered_at: string | null;
  answered_unclear_reason: string | null;
  appointment_date: string | null;
  appointment_time: string | null;
  amount: string | null;
  currency: string | null;
  menu_only: boolean | null;
  auswertung: Auswertung | null;
  summary: string | null;
  failure_reason: string | null;
  billed_at: string | null;
  call_control_id: string | null;
  assistant_id: string | null;
  callee_is_owner: boolean;
  caller_is_owner: boolean;
  elevenlabs_conversation_id: string | null;
  sip_call_id: string | null;
  result: Record<string, unknown> | null;
  objective_achieved: string | null;
  consults: GespeicherteRueckfrage[] | null;
  lookup_log: Nachschlageeintrag[] | null;
  no_speech_streak: string;
  consult_polled_at_ms: string;
  from_actual_e164: string | null;
  from_source: string | null;
  el_detector_counts: Detektorzahlen | null;
}

interface FehltInDerAnsicht {
  stream_token?: string;
  inbox_entry_at?: string | null;
  inbox_seen_at?: string | null;
  actual_cost_micro_cents?: string | null;
  cost_trued_at?: string | null;
  cost_trued_source?: string | null;
  cost_truing_attempts?: number;
  telnyx_conversation_id?: string | null;
  instanz?: string | null;
  cost_profile?: string | null;
  caller_turns?: number;
  webhook_anchors?: string[] | null;
  el_bound_at?: Date | null;
  el_fallback_at?: Date | null;
  bridged_at?: Date | null;
  el_call_control_id?: string | null;
}

type Zustandsspalten = { status: typeof ANRUF_AKTIV; ended_at: null } | { status: AnrufBeendetZustand; ended_at: string };

export type Anrufzeile = ImmerGelesen & FehltInDerAnsicht & Zustandsspalten;

type NichtAusDenSpalten = BestaetigteZeitzone & Pick<GespeicherterAnruf, "transcript" | "actionItemIds">;

const zahlOderNull = (wert: string | null | undefined) => (wert === null || wert === undefined ? null : Number(wert));

const isoOderNull = (wert: Date | null | undefined) => wert?.toISOString() ?? null;

function stammFelder(zeile: Anrufzeile) {
  return {
    id: zeile.id,
    tenantId: zeile.tenant_id,
    streamToken: zeile.stream_token,
    twilioSid: zeile.twilio_sid,
    direction: zeile.direction,
    from: zeile.from_e164,
    to: zeile.to_e164,
    goal: zeile.goal,
    openingLine: zeile.opening_line ?? null,
    openingLineSha256: zeile.opening_line_sha256 ?? null,
    briefing: zeile.briefing,
    constraints: zeile.constraints,
    context: zeile.context ?? null,
    mandate: zeile.mandate ?? null,
    callerName: zeile.caller_name,
    language: zeile.language,
    languageExplicit: zeile.language_explicit,
    recipientName: zeile.recipient_name ?? null,
    maxDurationS: zeile.max_duration_s,
    minutenfaktor: Number(zeile.minutenfaktor),
    requestedBy: zeile.requested_by,
    provider: zeile.provider,
  };
}

function zustandsFelder(zeile: Anrufzeile) {
  return zeile.status === ANRUF_AKTIV
    ? { status: zeile.status, endedAt: zeile.ended_at }
    : { status: zeile.status, endedAt: zeile.ended_at };
}

function verlaufFelder(zeile: Anrufzeile) {
  return {
    startedAt: zeile.started_at,
    answeredAt: zeile.answered_at,
    answeredUnclearReason: zeile.answered_unclear_reason ?? null,
    appointmentDate: zeile.appointment_date ?? null,
    appointmentTime: zeile.appointment_time ?? null,
    amount: zeile.amount ?? null,
    currency: zeile.currency ?? null,
    menuOnly: zeile.menu_only ?? null,
    auswertung: zeile.auswertung ?? null,
  };
}

function abschlussFelder(zeile: Anrufzeile) {
  return {
    summary: zeile.summary,
    failureReason: zeile.failure_reason ?? null,
    billedAt: zeile.billed_at ?? null,
    callControlId: zeile.call_control_id ?? null,
    assistantId: zeile.assistant_id ?? null,
    calleeIsOwner: zeile.callee_is_owner,
    callerIsOwner: zeile.caller_is_owner,
    inboxEntryAt: zeile.inbox_entry_at ?? null,
    inboxSeenAt: zeile.inbox_seen_at ?? null,
  };
}

function kostenFelder(zeile: Anrufzeile) {
  return {
    actualCostMicroCents: zahlOderNull(zeile.actual_cost_micro_cents),
    costTruedAt: zeile.cost_trued_at ?? null,
    costTruedSource: zeile.cost_trued_source ?? null,
    costTruingAttempts: zeile.cost_truing_attempts ?? 0,
  };
}

function kennungenFelder(zeile: Anrufzeile) {
  return {
    telnyxConversationId: zeile.telnyx_conversation_id ?? null,
    elevenlabsConversationId: zeile.elevenlabs_conversation_id ?? null,
    sipCallId: zeile.sip_call_id ?? null,
    instanz: zeile.instanz ?? null,
    costProfile: zeile.cost_profile ?? null,
    callerTurns: zeile.caller_turns ?? 0,
    result: ergebnisAusBestand(zeile),
    consults: zeile.consults ?? null,
    lookupLog: zeile.lookup_log ?? null,
    noSpeechStreak: Number(zeile.no_speech_streak),
    consultPolledAtMs: Number(zeile.consult_polled_at_ms),
  };
}

function leitungsFelder(zeile: Anrufzeile) {
  return {
    webhookAnchors: zeile.webhook_anchors ?? [],
    fromActualE164: zeile.from_actual_e164 ?? null,
    fromSource: zeile.from_source ?? null,
    elDetectorCounts: zeile.el_detector_counts ?? null,
    elBoundAt: isoOderNull(zeile.el_bound_at),
    elFallbackAt: isoOderNull(zeile.el_fallback_at),
    bridgedAt: isoOderNull(zeile.bridged_at),
    elCallControlId: zeile.el_call_control_id ?? null,
  };
}

export function anrufAusSpalten(zeile: Anrufzeile, dazu: NichtAusDenSpalten): GespeicherterAnruf {
  if (anrufZustandVon(zeile.status) === null) {
    throw new Error(`Anruf ${zeile.id}: unbekannter Zustand "${zeile.status}"`);
  }
  return {
    ...stammFelder(zeile),
    ...zustandsFelder(zeile),
    ...verlaufFelder(zeile),
    ...abschlussFelder(zeile),
    ...kostenFelder(zeile),
    ...kennungenFelder(zeile),
    ...leitungsFelder(zeile),
    ...dazu,
  };
}
