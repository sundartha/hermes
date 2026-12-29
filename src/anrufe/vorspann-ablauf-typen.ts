import type { setzeHoechstdauerOderFehler } from "../billing/eingang.ts";
import type { MinutenJeTarif } from "../config.ts";
import type { Endespeicher } from "./anruf-abschluss.ts";
import type { MeldeErledigt } from "./ende-anspruch.ts";
import type { LeitungAuflegen } from "./leitung-auflegen.ts";
import type { vermerkeUebergabeGescheitert } from "./inbound-uebergabe-gescheitert.ts";
import type { Bein, VorspannZustand, makeVorspannBruecke } from "./vorspann-bruecke.ts";
import type { Vorspann, setzeInstanzKennung } from "../elevenlabs/registry.ts";
import type { beiVorspannFrist, setzeKlingelfrist } from "./vorspann-fristen.ts";
import type { behandleOhneZustand } from "./vorspann-ohne-zustand.ts";

export interface Anruf {
  id: string;
  tenantId: string;
  status?: string;
  provider?: string;
  to: string;
  from: string;
  startedAt: string;
  streamToken: unknown;
  maxDurationS?: number;
  minutenfaktor: number;
  callControlId: string;
  elCallControlId: string;
  bridgedAt?: string | null;
  elFallbackAt?: string | null;
  failureReason?: string | null;
  elevenlabsConversationId?: string | null;
}

export interface Zustand extends VorspannZustand {
  abgehoben: boolean;
  token: string;
}

export interface Zeile extends Omit<Zustand, "stand" | "aufgelegt"> {
  text: string;
  stand: Record<string, number>;
  aufgelegt: string[];
}

export interface Ereignis {
  ereignis: string;
  callControlId: string;
  gemeldetUm?: string | undefined;
  hangupCause?: string | undefined;
  sipHangupCause?: string | undefined;
  hangupSource?: string | undefined;
  wiedergabeStatus?: string | null;
}

export interface Zugang {
  username: string;
  password: string;
}

export type Bezug = Pick<Anruf, "id" | "tenantId" | "status" | "provider"> & { elCallControlId?: string };

export interface Steuerung {
  bridge: (calleeId: Bein, ziel: { zielId: string | undefined }) => Promise<unknown>;
  dialCallControl: (anfrage: object) => Promise<{ callControlId?: string | null }>;
  playbackStart: (calleeId: Bein, wiedergabe: { audioUrl: string }) => Promise<unknown>;
  endCall: (providerCallSid: string) => Promise<unknown>;
  endCallViaCallControl: (callControlId: Bein) => Promise<unknown>;
}

export type Ursache = Pick<Ereignis, "hangupCause" | "sipHangupCause" | "hangupSource">;

export type Behandlung = Parameters<typeof behandleOhneZustand>[0];

export type Speicher = Behandlung["store"] &
  Endespeicher &
  Parameters<typeof makeVorspannBruecke>[0]["store"] &
  Parameters<typeof setzeKlingelfrist>[0]["store"] & {
    leseCall: (callId: string) => Promise<Anruf>;
    markAnswered: (callId: string) => Promise<unknown>;
    recordCallControlId: (callId: string, callControlId: string) => Promise<Pick<Anruf, "status"> | null>;
    recordElCallControlId: (callId: string, callControlId: string) => Promise<Pick<Anruf, "status" | "elCallControlId"> | null>;
    markInboundElFallback: (callId: string, zeitpunkt: string) => unknown;
  } & Parameters<typeof setzeHoechstdauerOderFehler>[0]["store"];

export type Konfiguration = Parameters<typeof setzeInstanzKennung>[0] &
  Parameters<typeof setzeKlingelfrist>[0]["config"] & {
    telephony: { telnyxCallControlAppId: string };
    server: { publicUrl: string };
    billing: { minutenJeTarif: MinutenJeTarif };
  };

export interface TtsAblage {
  put: (audio: object, optionen: { bisFreigabe: boolean; ttlMs: number }) => Promise<string>;
  release: (token: string | undefined) => unknown;
}

export interface ZustandsRef {
  tenantId: string;
  callId: string;
}

export interface BeinRef extends ZustandsRef {
  bein: Bein;
}

export interface ZustandsAblage {
  anlegen: (zeile: ZustandsRef & Partial<Zeile> & { token: string; text: string; ttlMs: number }) => Promise<unknown>;
  loesche: (ref: ZustandsRef) => Promise<unknown>;
  lade: (ref: ZustandsRef) => Promise<Zeile | null | undefined>;
  entnimm: (ref: ZustandsRef) => Promise<Zeile | null | undefined>;
  leseText: (ref: ZustandsRef) => Promise<string | null | undefined>;
  setzeCallee: (ref: ZustandsRef & { calleeId: string }) => Promise<string | undefined>;
  speichere: (zeile: ZustandsRef & { stand: Record<string, number> }) => Promise<unknown>;
  legeAufgelegtAn: (ref: BeinRef) => Promise<boolean>;
  beanspruecheAbgehoben: (ref: ZustandsRef) => Promise<boolean>;
  beanspruecheMarke: Parameters<typeof makeVorspannBruecke>[0]["vorspannZustand"]["beanspruecheMarke"];
}

export type Uebergabe = Parameters<typeof vermerkeUebergabeGescheitert>[1]["inboundBridges"];

export type Abhaengigkeiten = Omit<Behandlung, "voiceControl" | "store" | "logFehler" | "call" | "beiAufgelegt" | "ereignis" | "vomElBein" | "now"> & {
  voiceControl: (provider: string | undefined) => Steuerung;
  store: Speicher;
  config: Konfiguration;
  ttsStore: TtsAblage;
  vorspannZustand: ZustandsAblage;
  inboundBridges: Uebergabe;
  auflegen: LeitungAuflegen;
  ausgehendGesperrt: () => boolean | Promise<boolean>;
  now: () => number;
};

export interface Fehlschlag {
  call: Bezug;
  store: Speicher;
  inboundBridges: Uebergabe;
  now: () => number;
}

export interface Annahmefehler extends Fehlschlag {
  ohneAnnahme: boolean | undefined;
  rueckfall?: string;
  grund?: string;
}

export interface Auftrag {
  call: Anruf;
  zustand: Zustand;
}

export interface Beine {
  call: Bezug;
  zustand: VorspannZustand;
}

export interface EreignisAuftrag extends Auftrag {
  zugang: Zugang;
  ereignis: Ereignis;
  vomElBein: boolean;
  endeUm?: string | undefined;
  meldeErledigt?: MeldeErledigt | undefined;
}

export interface Aufgelegt {
  call: Bezug;
  zustand: VorspannZustand & { abgehoben?: boolean };
  vomElBein: boolean;
  leitungSteht?: boolean;
  ereignis?: Ereignis;
  abgehoben?: boolean;
  fehlergrund?: string | null;
  aufgelegt?: Set<Bein>;
  legeZurueck?: (() => Promise<void>) | undefined;
  endeUm?: string | undefined;
  meldeErledigt?: MeldeErledigt | undefined;
}

export interface Anfrage {
  call: Anruf;
  ereignis: Ereignis;
  anElAdresse?: boolean;
  zugang: Zugang;
  meldeErledigt?: MeldeErledigt | undefined;
  endeUm?: string | undefined;
}

export type LadeZustand = (call: Bezug) => Promise<Zustand | null | undefined>;

export interface VorspannAblauf {
  pruefe: (anfrage: { call: Anruf }) => Promise<{ grund: string | null }>;
  waehle: (anfrage: { call: Anruf; vorspann: Extract<Vorspann, { text: string }> }) => Promise<{ callControlId: string; gewaehltUm: string }>;
  beiFrist: (faellig: { callId: string; frist: Parameters<typeof beiVorspannFrist>[0]["frist"] | "klingel" }) => Promise<void>;
  behandle: (anfrage: Anfrage) => Promise<void> | undefined;
  gesagterText: (callId: string, tenantId: string) => Promise<string | null | undefined>;
}
