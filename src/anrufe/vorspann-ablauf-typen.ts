import type { setzeHoechstdauerOderFehler } from "../billing/eingang.ts";
import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import type { MinutenJeTarif } from "../config.ts";
import type { Endespeicher } from "./anruf-abschluss.ts";
import type { MeldeErledigt } from "./ende-anspruch.ts";
import type { LeitungAuflegen } from "./leitung-auflegen.ts";
import type { vermerkeUebergabeGescheitert } from "./inbound-uebergabe-gescheitert.ts";
import type { Bein, VorspannZustand, makeVorspannBruecke } from "./vorspann-bruecke.ts";
import type { VorspannZustandAblage } from "./vorspann-zustand-sql.ts";
import type { Vorspann, setzeInstanzKennung } from "../elevenlabs/registry.ts";
import type { Wahl } from "../telephony/registry.ts";
import type { ausgehendGesperrt } from "./outbound-gates.ts";
import type { beiVorspannFrist, setzeKlingelfrist } from "./vorspann-fristen.ts";
import type { behandleOhneZustand } from "./vorspann-ohne-zustand.ts";

export type Anruf = Pick<
  GespeicherterAnruf,
  | "id"
  | "tenantId"
  | "status"
  | "provider"
  | "to"
  | "from"
  | "startedAt"
  | "streamToken"
  | "maxDurationS"
  | "minutenfaktor"
  | "callControlId"
  | "elCallControlId"
  | "bridgedAt"
  | "elFallbackAt"
  | "failureReason"
>;

export interface Zustand extends VorspannZustand {
  abgehoben: boolean;
  token: string;
}

export interface Ereignis {
  ereignis: string;
  callControlId: string | null;
  gemeldetUm?: string | undefined;
  hangupCause?: string | undefined;
  sipHangupCause?: string | undefined;
  hangupSource?: string | undefined;
  wiedergabeStatus?: string | number | null;
}

export interface Zugang {
  username: string;
  password: string;
}

export type Bezug = Pick<Anruf, "id" | "tenantId" | "status" | "provider" | "elCallControlId">;

export interface Steuerung {
  bridge: (calleeId: Bein, ziel: { zielId: string | null | undefined }) => Promise<unknown>;
  dialCallControl: (wahl: Wahl) => Promise<{ callControlId?: string | null | undefined }>;
  playbackStart: (calleeId: Bein, wiedergabe: { audioUrl: string }) => Promise<unknown>;
}

export type Ursache = Pick<Ereignis, "hangupCause" | "sipHangupCause" | "hangupSource">;

export type Behandlung = Parameters<typeof behandleOhneZustand>[0];

export type Speicher = Behandlung["store"] &
  Endespeicher &
  Parameters<typeof makeVorspannBruecke>[0]["store"] &
  Parameters<typeof setzeKlingelfrist>[0]["store"] & {
    leseCall: (callId: string) => Promise<Anruf | null>;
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
  put: (audio: Extract<Vorspann, { text: string }>["audio"], optionen: { bisFreigabe: boolean; ttlMs: number }) => string | Promise<string>;
  release: (token: string) => unknown;
}

export type ZustandsAblage = Omit<VorspannZustandAblage, "raeumeAbgelaufene">;

export type Uebergabe = Parameters<typeof vermerkeUebergabeGescheitert>[1]["inboundBridges"];

export type Abhaengigkeiten = Omit<Behandlung, "voiceControl" | "store" | "logFehler" | "call" | "beiAufgelegt" | "legeNachEndeAuf" | "ereignis" | "vomElBein" | "now"> & {
  voiceControl: (provider: string | null) => Steuerung;
  store: Speicher;
  config: Konfiguration;
  ttsStore: TtsAblage;
  vorspannZustand: ZustandsAblage;
  inboundBridges: Uebergabe;
  auflegen: LeitungAuflegen;
  ausgehendGesperrt: () => ReturnType<typeof ausgehendGesperrt>;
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

export type LadeZustand = (call: Pick<Bezug, "id" | "tenantId">) => Promise<Zustand | null | undefined>;

export interface VorspannAblauf {
  pruefe: (anfrage: { call: Anruf }) => Promise<{ grund: string | null }>;
  waehle: (anfrage: { call: Anruf; vorspann: Extract<Vorspann, { text: string }> }) => Promise<{ callControlId: string; gewaehltUm: string }>;
  beiFrist: (faellig: { callId: string; frist?: Parameters<typeof beiVorspannFrist>[0]["frist"] }) => Promise<void>;
  behandle: (anfrage: Anfrage) => Promise<void> | undefined;
  gesagterText: (callId: string, tenantId: string) => Promise<string | null | undefined>;
}
