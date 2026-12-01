import type { anrufStart } from "../anrufe/start/anrufstart.ts";
import type {
  Abschlusswege,
  Endespeicher,
  Ergebnisspeicher,
} from "../telephony/anruf-abschluss.ts";
import type { makeAnrufstartAuftrag } from "./anrufstart-auftrag.ts";
import type { callLocaleOf } from "./call-locale.ts";
import type { permanentErrorStreakExceeded } from "./fehlerserie.ts";
import type { recordElevenLabsKostenBelege } from "./kosten-beleg.ts";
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

export interface Ergebnisfelder {
  appointmentDate: string | null;
  appointmentTime: string | null;
  amount: string | null;
  currency: string | null;
}

export type Auftragsspeicher = Parameters<typeof makeAnrufstartAuftrag<Anruf>>[0]["store"];

export type Belegspeicher = Parameters<typeof recordElevenLabsKostenBelege>[0]["store"];

export type Seriespeicher = Parameters<typeof permanentErrorStreakExceeded>[0]["store"];

export type Nachlaufbeanspruchen = (
  callId: string,
  nowIso: string,
) => Nachlaufanspruch | Promise<Nachlaufanspruch>;

export interface Anrufspeicher
  extends
    Auftragsspeicher,
    Belegspeicher,
    Ergebnisspeicher,
    Seriespeicher,
    Endespeicher<Promise<Anruf | null | undefined>> {
  leseCall: (callId: string) => Promise<Anruf | null>;
  getCall: (callId: string) => unknown;
  tenantContext: (tenantId: string) => Mandant;
  resolveProfile: (tenantId: string | undefined) => unknown;
  addTranscript: (callId: string, role: string, text: string) => unknown;
  addActionItem: (callId: string, text: string, type: string) => unknown;
  markAnswered: (callId: string) => unknown;
  trueUpAnsweredAt: (callId: string, answeredAtIso: string | null) => unknown;
  recordAnsweredUnclearReason: (callId: string, reason: string) => unknown;
  recordElevenlabsConversationId: (callId: string, conversationId: string) => unknown;
  recordSipCallId: (callId: string, sipCallId: string | undefined) => unknown;
  recordActualSender: (
    callId: string,
    absender: { e164: string | undefined; source: string },
  ) => unknown;
  recordElDetectorCounts: (
    callId: string,
    zaehlung: { elTags: number; elB1: number; stimmenAnzahl?: number },
  ) => unknown;
  recordProviderCollectedFields: (callId: string, felder: Ergebnisfelder) => unknown;
  setzeAbfrageFrist: (anfrage: {
    callId: string;
    tenantId: string;
    faelligAt: string;
  }) => Promise<unknown>;
  beanspruecheInboundElNachlauf?: Nachlaufbeanspruchen | undefined;
  markInboundElNachlaufStarted: Nachlaufbeanspruchen;
  leitungsplaetze?: { freigeben: (callId: string) => unknown } | undefined;
}

export interface Ergebnisziel<S extends Anrufspeicher = Anrufspeicher> {
  store: S;
  callId: string;
  conversation: Gespraech;
  politik: Politik;
}

export interface Ergebnisauftrag<S extends Anrufspeicher = Anrufspeicher> extends Ergebnisziel<S> {
  belegNachreifbar: boolean;
  stimmenAnzahlFuer: Stimmenzaehler;
}

export type Fertigmelder = (call: unknown) => void | Promise<void>;

export type Abschlussweg<S extends Anrufspeicher = Anrufspeicher> = Abschlusswege<Fertigmelder, S>;

export type Abrechnungswege<S extends Anrufspeicher = Anrufspeicher> = Omit<
  Abschlussweg<S>,
  "store"
>;

export type Abschlussdeps<S extends Anrufspeicher = Anrufspeicher> = Abschlussweg<S> & {
  endActiveCall: Auflegen;
  endCarrierCall: Auflegen;
  callId: string;
  nowMs: number;
};

export type Polldeps<S extends Anrufspeicher = Anrufspeicher> = Abschlussdeps<S> & {
  stimmenAnzahlFuer: Stimmenzaehler;
};

export type Recherchetor = (
  call: Anruf,
  resolveProfile: Anrufspeicher["resolveProfile"],
) => boolean;

export interface Abrufausgang<Status> {
  conversation: Gespraech | null;
  permanent: boolean;
  providerStatus: Status;
}

export type Abruf<Status> = (
  conversationId: string,
  callId: string,
  timeoutMs?: number,
) => Promise<Abrufausgang<Status>>;

export interface Pollauftrag<Status, S extends Anrufspeicher = Anrufspeicher> {
  store: S;
  fetchConversationSoft: Abruf<Status>;
  stimmenAnzahlFuer: Stimmenzaehler;
  callId: string;
}

export type Abschlussauftrag<S extends Anrufspeicher = Anrufspeicher> = Omit<
  Polldeps<S>,
  "endActiveCall" | "endCarrierCall"
> & { conversation: Gespraech };

export interface Nachlaufstart<S extends Anrufspeicher = Anrufspeicher> {
  store: S;
  laufendeInboundPolls: Set<string>;
  pollConversationResult: (callId: string, conversationId: string) => Promise<void>;
  callId: string;
}

export interface Abrufanfrage {
  account: Konto;
  conversationId: string;
  callId: string;
  timeoutMs: number | undefined;
}

export interface Inhaltsquellen<S extends Anrufspeicher = Anrufspeicher> {
  store: S;
  config: Konfiguration;
  consultAllowedForCall: Tor;
  lookupAvailableFor: Recherchetor;
}

export interface Startquellen<S extends Anrufspeicher = Anrufspeicher> {
  store: S;
  config: Konfiguration;
  settings: () => Konto;
  schreibeAbfrageFrist: Fristschreiber;
  beende: Omit<Abschlussdeps<S>, "store" | "callId" | "nowMs">;
}

export interface Outboundquellen<
  S extends Anrufspeicher = Anrufspeicher,
> extends Abrechnungswege<S> {
  store: S;
  config: Konfiguration;
  consultAllowedForCall?: Tor;
  lookupAvailableFor?: Recherchetor;
  endCarrierCall: Auflegen;
}

export interface Anredeangaben {
  owner: string;
  offenlegung: Textpaket;
}

export interface Drittauftrag extends Anredeangaben {
  locale: Anrufsprache;
  firstName: string;
  openingLine: string;
}

export interface Variablenauftrag extends Anredeangaben {
  call: Gespraechsauftrag;
  openingLine: string;
  eroeffnung?: string | undefined;
  voicemailOpening?: string | undefined;
  time: Zeitangaben;
  consultAllowed?: unknown;
  lookupAllowed?: unknown;
  tenantToken?: string | undefined;
  eroeffnungGesagt?: string | undefined;
  callLimitS?: string | undefined;
}

export interface Eroeffnung {
  text: string;
  pflichtsatz: string;
  voiceId: string;
}
