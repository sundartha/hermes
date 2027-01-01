import { z } from "zod";

import {
  type AnrufBeendetZustand,
  type Anrufkontext,
  type Anrufmandat,
  type Auswertung,
  type Detektorzahlen,
  type GespeicherteRueckfrage,
  type GespeicherterAnruf,
  type Nachschlageeintrag,
  ANRUF_AKTIV,
  BESTAETIGTE_ZEITZONE_ZEILE,
  EROEFFNUNG_ZEILE,
  anrufZustandVon,
  bestaetigteZeitzone,
  ergebnisAusBestand,
} from "../begriffe/eingang.ts";

const text = z.string();
const textOderLeer = text.nullable();
const ganzzahl = z.union([z.string(), z.number()]);
const zeitpunkt = z.date().nullish();

const IMMER_GELESEN = z.object({
  id: text,
  tenant_id: text,
  twilio_sid: textOderLeer,
  direction: text,
  from_e164: textOderLeer,
  to_e164: textOderLeer,
  goal: textOderLeer,
  ...EROEFFNUNG_ZEILE.shape,
  briefing: textOderLeer,
  constraints: textOderLeer,
  context: z.custom<Anrufkontext | null>(),
  mandate: z.custom<Anrufmandat | null>(),
  caller_name: textOderLeer,
  language: text,
  language_explicit: z.boolean(),
  recipient_name: textOderLeer,
  max_duration_s: z.number().nullable(),
  minutenfaktor: ganzzahl,
  requested_by: textOderLeer,
  provider: textOderLeer,
  started_at: text,
  answered_at: textOderLeer,
  answered_unclear_reason: textOderLeer,
  appointment_date: textOderLeer,
  appointment_time: textOderLeer,
  amount: textOderLeer,
  currency: textOderLeer,
  menu_only: z.boolean().nullable(),
  auswertung: z.custom<Auswertung | null>(),
  summary: textOderLeer,
  failure_reason: textOderLeer,
  billed_at: textOderLeer,
  call_control_id: textOderLeer,
  assistant_id: textOderLeer,
  callee_is_owner: z.boolean(),
  caller_is_owner: z.boolean(),
  elevenlabs_conversation_id: textOderLeer,
  sip_call_id: textOderLeer,
  result: z.custom<Record<string, unknown> | null>(),
  objective_achieved: textOderLeer,
  consults: z.custom<GespeicherteRueckfrage[] | null>(),
  lookup_log: z.custom<Nachschlageeintrag[] | null>(),
  no_speech_streak: ganzzahl,
  consult_polled_at_ms: ganzzahl.default(0),
  from_actual_e164: textOderLeer,
  from_source: textOderLeer,
  el_detector_counts: z.custom<Detektorzahlen | null>(),
  status: text,
  ended_at: textOderLeer,
  ...BESTAETIGTE_ZEITZONE_ZEILE.shape,
});

const FEHLT_IN_DER_ANSICHT = z.object({
  stream_token: text.optional(),
  inbox_entry_at: text.nullish(),
  inbox_seen_at: text.nullish(),
  telnyx_conversation_id: text.nullish(),
  instanz: text.nullish(),
  cost_profile: text.nullish(),
  caller_turns: z.number().optional(),
  webhook_anchors: z.custom<string[] | null | undefined>(),
  el_bound_at: zeitpunkt,
  el_fallback_at: zeitpunkt,
  bridged_at: zeitpunkt,
  el_call_control_id: text.nullish(),
});

type Zustandsspalten = { status: typeof ANRUF_AKTIV; ended_at: null } | { status: AnrufBeendetZustand; ended_at: string };

const ANRUFZEILE = IMMER_GELESEN.merge(FEHLT_IN_DER_ANSICHT).and(z.custom<Zustandsspalten>());

export type Anrufzeile = z.infer<typeof ANRUFZEILE>;

type NichtAusDenSpalten = Pick<GespeicherterAnruf, "transcript" | "actionItemIds">;

export const leseAnrufzeile = (zeile: unknown): Anrufzeile => ANRUFZEILE.parse(zeile);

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
    ...kennungenFelder(zeile),
    ...leitungsFelder(zeile),
    ...bestaetigteZeitzone(zeile),
    ...dazu,
  };
}
