import type { ANRUF_AKTIV, AnrufBeendetZustand } from "./anruf-zustand.ts";
import type { Auswertung } from "./auswertung.ts";
import type { AnrufErgebnis } from "./call-result.ts";
import type { GespeicherteRueckfrage } from "./rueckfrage.ts";
import type { BestaetigteZeitzone } from "./sprache-zeit.ts";

export interface Anrufkontext {
  summary?: string;
  recipient_relationship?: string;
  desired_outcome?: string;
  key_facts?: string[];
  open_questions?: string[];
}

export interface Anrufmandat {
  decide_freely?: string;
  fallback_order?: string;
}

export interface Transkriptzeile {
  role: string;
  text: string;
  at: string;
}

export interface Nachschlageeintrag {
  seq: number;
  query: string;
  askedAt: string;
  dauerMs: number | null;
  ok: boolean | null;
  factCount: number | null;
}

export interface Detektorzahlen {
  elTags: number;
  elB1: number;
  stimmenAnzahl?: number;
}

interface AnrufKern extends BestaetigteZeitzone {
  id: string;
  tenantId: string;
  streamToken: string | undefined;
  twilioSid: string | null;
  direction: string;
  from: string | null;
  to: string | null;
  goal: string | null;
  openingLine: string | null;
  openingLineSha256: string | null;
  briefing: string | null;
  constraints: string | null;
  context: Anrufkontext | null;
  mandate: Anrufmandat | null;
  callerName: string | null;
  language: string;
  languageExplicit: boolean;
  recipientName: string | null;
  maxDurationS: number | null;
  minutenfaktor: number;
  requestedBy: string | null;
  provider: string | null;
  startedAt: string;
  answeredAt: string | null;
  answeredUnclearReason: string | null;
  appointmentDate: string | null;
  appointmentTime: string | null;
  amount: string | null;
  currency: string | null;
  menuOnly: boolean | null;
  auswertung: Auswertung | null;
  transcript: Transkriptzeile[];
  summary: string | null;
  failureReason: string | null;
  billedAt: string | null;
  callControlId: string | null;
  assistantId: string | null;
  calleeIsOwner: boolean;
  callerIsOwner: boolean;
  inboxEntryAt: string | null;
  inboxSeenAt: string | null;
  actualCostMicroCents: number | null;
  costTruedAt: string | null;
  costTruedSource: string | null;
  costTruingAttempts: number;
  telnyxConversationId: string | null;
  elevenlabsConversationId: string | null;
  sipCallId: string | null;
  instanz: string | null;
  costProfile: string | null;
  callerTurns: number;
  result: AnrufErgebnis | null;
  consults: GespeicherteRueckfrage[] | null;
  lookupLog: Nachschlageeintrag[] | null;
  noSpeechStreak: number;
  consultPolledAtMs: number;
  actionItemIds: string[];
  webhookAnchors: string[];
  fromActualE164: string | null;
  fromSource: string | null;
  elDetectorCounts: Detektorzahlen | null;
  elBoundAt: string | null;
  elFallbackAt: string | null;
  bridgedAt: string | null;
  elCallControlId: string | null;
}

export interface AktiverAnruf extends AnrufKern {
  status: typeof ANRUF_AKTIV;
  endedAt: null;
}

export interface BeendeterAnruf extends AnrufKern {
  status: AnrufBeendetZustand;
  endedAt: string;
}

export type GespeicherterAnruf = AktiverAnruf | BeendeterAnruf;
