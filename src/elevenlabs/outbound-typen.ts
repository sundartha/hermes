import type { anrufStart } from "../anrufe/start/anrufstart.ts";
import type { makeAnrufstartAuftrag } from "./anrufstart-auftrag.ts";
import type { callLocaleOf } from "./call-locale.ts";
import type { nachlaufPolitikFuer } from "./nachlauf-politik.ts";
import type { ermittleStimmenAnzahl } from "./wirksame-stimme.ts";

export interface Auftragskontext {
  summary?: unknown;
  recipient_relationship?: unknown;
  desired_outcome?: unknown;
  key_facts?: unknown;
}

export interface Mandat {
  decide_freely?: unknown;
  fallback_order?: unknown;
}

export interface Gespraechsauftrag {
  id?: string;
  to?: unknown;
  goal?: unknown;
  constraints?: unknown;
  context?: Auftragskontext | null | undefined;
  briefing?: unknown;
  mandate?: Mandat | null | undefined;
  language?: string | null | undefined;
  calleeIsOwner?: unknown;
  maxDurationS?: number | null | undefined;
  openingLine?: unknown;
  openingLineSha256?: unknown;
}

export interface Transkripteintrag {
  role: string;
  text: string;
}

export interface Anruf extends Gespraechsauftrag {
  id: string;
  tenantId: string;
  to: string;
  status?: string;
  startedAt: string;
  answeredAt?: string | null;
  endedAt?: string | null;
  elNachlaufStartedAt?: string | null;
  elevenlabsConversationId?: string | null;
  costProfile?: string | null;
  elFallbackAt?: string | null;
  transcript?: Transkripteintrag[] | null;
}

export interface Anbieterzeile {
  role?: string;
  message?: string | null;
}

export type Gesprochen = Anbieterzeile & { message: string };

export interface Gespraech {
  conversation_id?: unknown;
  status?: string;
  transcript?: (Anbieterzeile | null)[] | null;
  metadata?: {
    start_time_unix_secs?: unknown;
    call_duration_secs?: number | null;
    error?: { reason?: unknown; code?: number | string | null } | null;
    phone_call?: {
      agent_number?: string;
      call_id?: string;
      call_sid?: unknown;
      phone_number_id?: string;
    } | null;
  } | null;
  analysis?: {
    data_collection_results?: Partial<
      Record<string, { value?: string | number | boolean | null }>
    > | null;
    transcript_summary?: string | null;
  } | null;
}

export interface Anker {
  answeredAtIso: string | null;
  unclearReason: string | null;
  keepExistingAnchor: boolean;
}

export type Politik = ReturnType<typeof nachlaufPolitikFuer>;

export type Anrufsprache = ReturnType<typeof callLocaleOf>;

export type Textpaket = Anrufsprache["offenlegungTexte"];

export interface Zeitangaben {
  ownerZone?: string;
  calleeZone?: string;
  calleeZoneHypothesis?: string;
  today?: string;
}

export interface Eroeffnungsangaben {
  eroeffnung?: string;
  opening_line?: string;
  eroeffnung_gesagt?: string;
  voicemail_line?: string;
}

export interface Inhalt {
  dynamic_variables: Eroeffnungsangaben & Partial<Record<string, string>>;
  conversation_config_override: ReturnType<typeof anrufStart>["override"];
  environment?: string | undefined;
}

export interface Mandant {
  ownerName: string | null;
  firstName: string;
}

export interface Nachlaufanspruch {
  call: Anruf & { elevenlabsConversationId: string };
  changed: boolean;
}

export interface Konto {
  apiBase: string;
  apiKey: string;
  resultPollMs?: number | undefined;
  erwarteterMedienweg?: string;
  environment?: string;
  anrufstartWartefristMs?: number;
}

export type Konfiguration = Parameters<typeof ermittleStimmenAnzahl>[0]["config"] & {
  voice: { elevenLabsToolToken: string; elevenLabsOutbound: Konto };
};

export type Auflegen = (callId: string) => Promise<unknown>;

export type Stimmenzaehler = (callId: string) => Promise<number | null>;

export type Tor = (call: Anruf, profil: unknown) => boolean;

export interface Inhaltsauftrag {
  call: Gespraechsauftrag;
  ownerName: string | null;
  firstName: string;
  time: Zeitangaben;
  locale: Anrufsprache;
  consultAllowed?: unknown;
  lookupAllowed?: unknown;
  tenantToken?: string | undefined;
  eroeffnungGesagt?: string | undefined;
  environment?: string | undefined;
}

export type Verbindung = Omit<
  Parameters<typeof makeAnrufstartAuftrag<Anruf>>[0],
  | "store"
  | "anbieterGespraeche"
  | "haltAnrufStartFest"
  | "beendeStartUnklar"
  | "mandantenToken"
  | "wartefristMs"
>;

export type Fristschreiber = (call: Anruf, abstandMs: number) => Promise<void>;

export interface ElevenLabsOutbound {
  macheAnrufstartAuftrag: (
    verbindung: Verbindung,
  ) => ReturnType<typeof makeAnrufstartAuftrag<Anruf>>;
  initInhaltFor: (call: Anruf, eroeffnungGesagt?: string) => Inhalt;
  endActiveCall: Auflegen;
  abfrageDurchLauf: Auflegen;
  startInboundNachlauf: Auflegen;
  awaitAndPersistInboundElResult: Auflegen;
}
